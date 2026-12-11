import { defineMiddleware } from 'astro:middleware';
import { loadConfig, clientAllowed } from './server/service-core.mjs';

// This single-person app accepts only clients allowed by its service config.
export const onRequest = defineMiddleware((context, next) => {
  if (!process.env.REVIEW_TRACKER_CONFIG) return new Response('Start the app with review-tracker serve or open.', {status:503});
  try {
    if (!clientAllowed(context.clientAddress, loadConfig())) return new Response('Forbidden', {status:403});
  } catch {
    return new Response('Service configuration is invalid; use config validate.', {status:503});
  }
  return next();
});
