import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers';
import { handleBacktestCsv } from '../../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleBacktestCsv(req, res);
}
