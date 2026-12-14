import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers.js';
import { handleQuotes } from '../lib/aurix/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleQuotes(req, res);
}
