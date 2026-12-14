import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers';
import { handleBacktestRun } from '../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestRun(req, res);
}
