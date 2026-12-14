import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers.js';
import { handleBacktestCsv } from '../../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestCsv(req, res);
}
