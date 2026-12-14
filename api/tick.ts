import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers.js';
import { handleTick } from '../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleTick(req, res);
}
