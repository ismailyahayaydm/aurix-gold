import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers.js';
import { handleHealth } from '../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleHealth(req, res);
}
