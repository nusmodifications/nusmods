import { getVenueProposals, postVenueFeedback } from '../src/serverless/venue-feedback.js';
import {
  createRouteHandler,
  defaultFallback,
  defaultRescue,
  type Handler,
  type MethodHandlers,
} from '../src/serverless/handler';

const methodHandlers: MethodHandlers = {
  GET: getVenueProposals as Handler,
  POST: postVenueFeedback as Handler,
};

export default createRouteHandler(methodHandlers, defaultFallback, defaultRescue(true));
