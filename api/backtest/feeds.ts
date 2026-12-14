import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers.js';
import { handleBacktestFeeds } from '../../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestFeeds(req, res);
}
