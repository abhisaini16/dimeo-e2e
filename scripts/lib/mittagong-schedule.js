// Schedule for Mittagong PO (Mon-Fri only; the planner skips weekends). See lib/nisarg-chain.js:
// Bowral 5:20-5:40pm, then Mittagong and Moss Vale each 50-70 min after the previous site; ~1 min sessions.
module.exports = require('./nisarg-chain').makeLib('mittagong');
