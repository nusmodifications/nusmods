import { init } from '@sentry/node';

// Bootstraps Sentry
if (process.env.NODE_ENV === 'production') {
  init({ dsn: 'https://4d9f8987a48c4752afec87164318da5c@sentry.io/1378632' });
}
