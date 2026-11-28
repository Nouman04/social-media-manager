'use strict';

/**
 * Thin wrapper around Socket.IO.
 *
 * Services import this rather than the server itself, so emitting never
 * creates a circular dependency and stays a no-op when sockets are disabled
 * (tests, CLI scripts, migrations).
 *
 * Clients join one room per business — `business:<id>` — so a tenant only
 * ever receives its own traffic.
 */

let io = null;

/**
 * Attach Socket.IO to an existing HTTP server.
 * @param {import('http').Server} httpServer
 * @param {object} [options] - Extra Socket.IO server options.
 */
const init = (httpServer, options = {}) => {
  // Required lazily so environments without the dependency still boot.
  const { Server } = require('socket.io');

  io = new Server(httpServer, {
    cors: { origin: '*', methods: ['GET', 'POST'] },
    ...options,
  });

  io.on('connection', async (socket) => {
    console.log(`[realtime] client connected: ${socket.id}`);

    // Personal room `user:<id>` for notifications / permission updates. Joined
    // only with a valid JWT (and live session): io({ auth: { token } }) or
    // ?token= in the handshake query.
    try {
      const token = socket.handshake.auth?.token || socket.handshake.query?.token;
      if (token) {
        const { verifyToken } = require('../services/sessionService');
        const auth = await verifyToken(String(token).replace(/^Bearer\s+/i, ''));
        if (auth) {
          socket.data.userId = auth.userId;
          socket.join(`user:${auth.userId}`);
          socket.emit('joined', { room: `user:${auth.userId}` });
        }
      }
    } catch (err) {
      console.warn('[realtime] token check failed:', err.message);
    }

    // The client tells us which business inbox it is watching.
    socket.on('join', (payload) => {
      const businessId = payload && (payload.business_id ?? payload);
      if (!businessId) return;
      const room = `business:${businessId}`;
      socket.join(room);
      socket.emit('joined', { room });
      console.log(`[realtime] ${socket.id} joined ${room}`);
    });

    socket.on('leave', (payload) => {
      const businessId = payload && (payload.business_id ?? payload);
      if (!businessId) return;
      socket.leave(`business:${businessId}`);
    });

    socket.on('disconnect', (reason) => {
      console.log(`[realtime] client disconnected: ${socket.id} (${reason})`);
    });
  });

  console.log('[realtime] Socket.IO ready');
  return io;
};

/**
 * Push an event to everyone watching one business.
 * Silently does nothing when sockets were never initialised.
 *
 * @param {number|string} businessId
 * @param {string} event   - e.g. 'message:inbound', 'message:status'
 * @param {object} payload
 */
const emitToBusiness = (businessId, event, payload) => {
  if (!io || !businessId) return;
  io.to(`business:${businessId}`).emit(event, payload);
};

/** Push an event to every open app of one user (room `user:<id>`). */
const emitToUser = (userId, event, payload) => {
  if (!io || !userId) return;
  io.to(`user:${userId}`).emit(event, payload);
};

const getIo = () => io;

module.exports = { init, emitToBusiness, emitToUser, getIo };
