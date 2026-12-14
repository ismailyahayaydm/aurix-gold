import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers.js';
import { handleBacktestHydrate } from '../../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestHydrate(req, res);
}
