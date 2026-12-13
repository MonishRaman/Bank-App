const serverless = require('serverless-http');

let cachedHandler = null;

exports.handler = async (event, context) => {
  if (!cachedHandler) {
    const { app } = await import('../../server/app.js');
    cachedHandler = serverless(app);
  }
  return cachedHandler(event, context);
};
