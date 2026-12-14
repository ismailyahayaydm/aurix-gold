import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers';
import { handleBacktestSync } from '../../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestSync(req, res);
}
