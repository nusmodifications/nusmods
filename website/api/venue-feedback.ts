import { handleVenueFeedback } from '../src/serverless/venue-feedback';
import {
  createRouteHandler,
  defaultFallback,
  defaultRescue,
  Handler,
  MethodHandlers,
} from '../src/serverless/handler';

const handlePost: Handler = handleVenueFeedback;

const methodHandlers: MethodHandlers = {
  POST: handlePost,
};

export default createRouteHandler(methodHandlers, defaultFallback, defaultRescue(true));
