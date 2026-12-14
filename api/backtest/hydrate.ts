import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers';
import { handleBacktestHydrate } from '../../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestHydrate(req, res);
}
