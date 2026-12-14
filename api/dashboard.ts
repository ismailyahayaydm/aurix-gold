import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers.js';
import { handleDashboard } from '../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleDashboard(req, res);
}
