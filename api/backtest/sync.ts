import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers.js';
import { handleBacktestSync } from '../../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestSync(req, res);
}
