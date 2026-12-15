import { getVenueProposals, postVenueFeedback } from '../src/serverless/venue-feedback';
import {
  createRouteHandler,
  defaultFallback,
  defaultRescue,
  type MethodHandlers,
} from '../src/serverless/handler';

// Both handlers are already declared `: Handler` in the serverless module;
// no casts needed (matches api/nus/mpe/submissions.ts).
const methodHandlers: MethodHandlers = {
  GET: getVenueProposals,
  POST: postVenueFeedback,
};

export default createRouteHandler(methodHandlers, defaultFallback, defaultRescue(true));
