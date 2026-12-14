import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers.js';
import { handleBacktestRun } from '../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestRun(req, res);
}
