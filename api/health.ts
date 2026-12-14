import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers';
import { handleHealth } from '../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleHealth(req, res);
}
