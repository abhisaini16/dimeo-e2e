// Schedule for Moss Vale PO (Mon-Fri only; the planner skips weekends). See lib/nisarg-chain.js:
// Bowral 5:30pm, then Mittagong and Moss Vale each 50-70 min after the previous site; ~1 min sessions.
module.exports = require('./nisarg-chain').makeLib('moss-vale');
