import { captureException as sentryCaptureException, withScope } from '@sentry/browser';
import { each, size } from 'lodash-es';

export function captureException(error: Error, extra: { [key: string]: unknown } = {}) {
  withScope((scope) => {
    each(extra, (_data, key) => {
      scope.setExtra(key, extra[key]);
    });

    sentryCaptureException(error);

    console.error(error); // eslint-disable-line no-console
    if (size(extra) > 0) console.error(extra); // eslint-disable-line no-console
  });
}

/**
 * Higher order function that returns a error handler useful when injecting
 * scripts using <script> tags
 */
export function getScriptErrorHandler(scriptName: string) {
  return (error: unknown) => {
    if (error instanceof Error) {
      captureException(error);
    } else {
      captureException(new Error(`Error instantiating ${scriptName}`), {
        error,
      });
    }
  };
}
