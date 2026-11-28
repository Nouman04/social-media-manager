require('dotenv').config();
const JwtStrategy = require('passport-jwt').Strategy;
const ExtractJwt = require('passport-jwt').ExtractJwt;
const { User } = require('../../models');

const initializePassport = (passport) => {
  passport.use(
    new JwtStrategy(
      {
        secretOrKey: process.env.NODE_SECRET_KEY || 'smm_secret_key',
        jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      },
      async function (payload, next) {
        try {
          // A token whose session was revoked (sign out other devices, password change) is rejected.
          const { acceptPayload } = require('../services/sessionService');
          if (!(await acceptPayload(payload))) {
            return next(null, false, { message: 'Session expired or signed out' });
          }
          const user = await User.findByPk(payload.id);
          if (!user) {
            return next(null, false);
          }
          // The session id is needed by /users/me/sessions ("current") and password change.
          user.sid = payload.sid || null;
          return next(null, user);
        } catch (err) {
          return next(err, false);
        }
      }
    )
  );
};

module.exports = initializePassport;
