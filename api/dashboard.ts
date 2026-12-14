import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers';
import { handleDashboard } from '../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleDashboard(req, res);
}
