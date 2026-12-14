import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers.js';
import { handleQuotesStream } from '../../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleQuotesStream(req, res);
}
