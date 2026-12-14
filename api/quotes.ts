import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers';
import { handleQuotes } from '../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleQuotes(req, res);
}
