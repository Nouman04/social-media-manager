require("dotenv").config();
const express = require("express");
const http = require("http");
const path = require("path");
const bodyParser = require("body-parser");
const cors = require("cors");
const passport = require("passport");
const initializePassport = require("./src/config/passportConfig");
const realtime = require("./src/helpers/realtime");
const campaignQueue = require("./src/queues/campaignQueue");
const campaignService = require("./src/services/campaignService");
const requestContext = require("./src/middleware/requestContext");

const twoFactorAuthRoutes = require("./src/routes/twoFactorAuthRoutes");
const rbacRoutes = require("./src/routes/rbacRoutes");
const businessRoutes = require("./src/routes/businessRoutes");
const businessUserRoutes = require("./src/routes/businessUserRoutes");
const whatsappRoutes = require("./src/routes/whatsappRoutes");
const instagramRoutes = require("./src/routes/instagramRoutes");
const messengerRoutes = require("./src/routes/messengerRoutes");
const metaWebhookRoutes = require("./src/routes/metaWebhookRoutes");
const userRoutes = require("./src/routes/userRoutes");
const countryRoutes = require("./src/routes/countryRoutes");
const planRoutes = require("./src/routes/planRoutes");
const subscriptionRoutes = require("./src/routes/subscriptionRoutes");
const contactRoutes = require("./src/routes/contactRoutes");
const campaignRoutes = require("./src/routes/campaignRoutes");
const socialPostRoutes = require("./src/routes/socialPostRoutes");

const app = express();
const PORT = process.env.NODE_PORT || process.env.PORT || 5000;

initializePassport(passport);

// Stripe disabled: subscriptions are approved manually (/subscriptions/requests).
// const stripeWebhookRoutes = require("./src/routes/stripeWebhookRoutes");

app.use(requestContext);
app.use(cors());

// Stripe Webhook needs raw body, mount it before body-parser
// app.use("/api/v1/stripe", stripeWebhookRoutes);

app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(passport.initialize());

// ── Serve locally saved media files (downloaded from Meta)
app.use('/public', express.static(path.join(__dirname, 'src/public')));

app.use("/auth", twoFactorAuthRoutes);
app.use("/rbac", rbacRoutes);
app.use("/business", businessRoutes);
app.use("/business-users", businessUserRoutes);
app.use("/api/v1/whatsapp", whatsappRoutes);
app.use("/api/v1/instagram", instagramRoutes);
app.use("/api/v1/messenger", messengerRoutes);
// Shared Instagram/Messenger webhook — one Callback URL for both.
// WhatsApp keeps its own separate webhook (see whatsappRoutes.js).
app.use("/api/v1/meta", metaWebhookRoutes);
app.use("/api/v1/contacts", contactRoutes);
app.use("/api/v1/campaigns", campaignRoutes);
app.use("/api/v1/posts", socialPostRoutes);
app.use("/api/v1/inbox", require("./src/routes/inboxRoutes"));
app.use("/api/v1/tags", require("./src/routes/tagRoutes"));
app.use("/api/v1/dashboard", require("./src/routes/dashboardRoutes"));
app.use("/api/v1/notifications", require("./src/routes/notificationRoutes"));
const crmRoutes = require("./src/routes/crmRoutes");
app.use("/api/v1/pipeline", crmRoutes.pipeline);
app.use("/api/v1/deals", crmRoutes.deals);
app.use("/api/v1/tickets", crmRoutes.tickets);
app.use("/api/v1/ticket-categories", crmRoutes.categories);
app.use("/api/v1/sla-policies", crmRoutes.sla);
app.use("/api/v1/ai-agent", require("./src/routes/aiAgentRoutes"));
app.use("/users", userRoutes);
app.use("/countries", countryRoutes);
app.use("/plans", planRoutes);
app.use("/subscriptions", subscriptionRoutes);
app.use("/admin", require("./src/routes/adminRoutes"));

app.get("/", (req, res) => {
  res.json({ success: true, message: "SMM API Server Running" });
});

// Malformed JSON body (e.g. an unquoted uuid): answer with a clear 400 JSON instead of Express's HTML error page.
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      success: false,
      message: "Invalid JSON body",
      details: [err.message, "Strings such as uuids must be in double quotes, e.g. \"business_uuid\": \"78c2fac4-...\""],
    });
  }
  return next(err);
});
app.get("/pricing", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/pricing.html"));
});

// Stripe Checkout success_url lands here
app.get("/success", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/success.html"));
});

// Meta App Dashboard's Privacy Policy / Terms of Service URL fields point here.
app.get("/privacy-policy", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/privacy-policy.html"));
});
app.get("/terms-of-service", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/terms-of-service.html"));
});
app.get("/ai-agent-demo", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/ai-agent-demo.html"));
});
app.get("/data-deletion", (req, res) => {
  res.sendFile(path.join(__dirname, "src/public/data-deletion.html"));
});

// Socket.IO needs the underlying HTTP server, so create it explicitly
// rather than letting app.listen() build one internally.
const server = http.createServer(app);
realtime.init(server);

server.listen(PORT, () => {
  console.log(`SMM App is listening at port: ${PORT}`);
});

// Campaign sends run from the BullMQ queue (Redis at REDIS_URL, default
// redis://127.0.0.1:6379). Jobs survive restarts and resume here.
campaignQueue.startWorker(campaignService.processRecipient);

// Manual (admin-approved) subscriptions expire after ends_at. Hourly is plenty.
const { expireManualSubscriptions } = require("./src/controllers/subscriptionRequestController");
const runExpiry = () => expireManualSubscriptions()
  .then(n => n && console.log(`[subscriptions] expired ${n} manual subscription(s)`))
  .catch(err => console.warn("[subscriptions] expiry job failed:", err.message));
setTimeout(runExpiry, 10 * 1000);
setInterval(runExpiry, 60 * 60 * 1000);

// Ticket SLA: recompute on_track / at_risk / breached and announce breaches.
const { refreshSla } = require("./src/services/ticketService");
setInterval(() => refreshSla()
  .then(n => n && console.log(`[tickets] SLA updated on ${n} ticket(s)`))
  .catch(err => console.warn("[tickets] SLA job failed:", err.message)), 60 * 1000);

// Notifications older than 90 days are deleted once a day.
const { cleanup: cleanupNotifications } = require("./src/services/notificationService");
setInterval(() => cleanupNotifications()
  .then(n => n && console.log(`[notifications] removed ${n} old notification(s)`))
  .catch(err => console.warn("[notifications] cleanup failed:", err.message)), 24 * 60 * 60 * 1000);

// Snoozed inbox conversations reopen at snoozed_until.
const { wakeSnoozed } = require("./src/services/inboxService");
setInterval(() => wakeSnoozed()
  .then(n => n && console.log(`[inbox] reopened ${n} snoozed conversation(s)`))
  .catch(err => console.warn("[inbox] snooze job failed:", err.message)), 60 * 1000);

module.exports = app;
