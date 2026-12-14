import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers';
import { handleBacktestFeeds } from '../../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestFeeds(req, res);
}
