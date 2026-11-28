'use strict';

/**
 * Pipeline, deals, tickets, ticket categories and SLA policies.
 * Every route needs a signed-in member of the business named by business_uuid
 * (query for GET/DELETE, body for POST/PUT/PATCH) holding the listed permission.
 * Records are addressed by uuid.
 */
const express = require('express');
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');
const can = require('../middleware/requirePermission');
const c = require('../controllers/crmController');

const guard = [authenticate, authorizeBusiness.byUuid];

// /api/v1/pipeline
const pipeline = express.Router();
pipeline.use(...guard);
pipeline.get('/stages', can('pipeline.view', 'deals.view'), c.listStages);
pipeline.post('/stages', can('pipeline.create'), c.createStage);
pipeline.put('/stages/reorder', can('pipeline.edit'), c.reorderStages); // before /stages/:uuid
pipeline.put('/stages/:uuid', can('pipeline.edit'), c.updateStage);
pipeline.delete('/stages/:uuid', can('pipeline.delete'), c.deleteStage);
pipeline.get('/summary', can('pipeline.view', 'deals.view'), c.pipelineSummary);

// /api/v1/deals
const deals = express.Router();
deals.use(...guard);
deals.get('/', can('deals.view'), c.board);
deals.post('/', can('deals.create'), c.createDeal);
deals.get('/:uuid', can('deals.view'), c.getDeal);
deals.put('/:uuid', can('deals.edit'), c.updateDeal);
deals.delete('/:uuid', can('deals.delete'), c.deleteDeal);
deals.patch('/:uuid/move', can('deals.move_stage'), c.moveDeal);
deals.get('/:uuid/activity', can('deals.view'), c.dealActivity);
deals.post('/:uuid/notes', can('deals.edit'), c.addDealNote);

// /api/v1/tickets
const ticketsRouter = express.Router();
ticketsRouter.use(...guard);
const TICKET_WRITE = can('tickets.edit', 'tickets.assign', 'tickets.close');
ticketsRouter.get('/', can('tickets.view'), c.listTickets);
ticketsRouter.get('/stats', can('tickets.view'), c.ticketStats); // before /:uuid
ticketsRouter.post('/', can('tickets.create'), c.createTicket);
ticketsRouter.post('/from-conversation', can('tickets.create'), c.fromConversation);
ticketsRouter.get('/:uuid', can('tickets.view'), c.getTicket);
ticketsRouter.put('/:uuid', TICKET_WRITE, c.updateTicket);
ticketsRouter.patch('/:uuid', TICKET_WRITE, c.updateTicket);
ticketsRouter.delete('/:uuid', can('tickets.edit'), c.deleteTicket);
ticketsRouter.get('/:uuid/timeline', can('tickets.view'), c.timeline);
ticketsRouter.post('/:uuid/notes', can('tickets.edit'), c.addTicketNote);

// /api/v1/ticket-categories and /api/v1/sla-policies
const SETUP = can('tickets.categories.manage');
const categories = express.Router();
categories.use(...guard);
categories.get('/', can('tickets.view'), c.listCategories);
categories.post('/', SETUP, c.createCategory);
categories.put('/:uuid', SETUP, c.updateCategory);
categories.delete('/:uuid', SETUP, c.deleteCategory);

const sla = express.Router();
sla.use(...guard);
sla.get('/', can('tickets.view'), c.listSla);
sla.post('/', SETUP, c.createSla);
sla.put('/:uuid', SETUP, c.updateSla);
sla.delete('/:uuid', SETUP, c.deleteSla);

module.exports = { pipeline, deals, tickets: ticketsRouter, categories, sla };
