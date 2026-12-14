import type { ApiRequest, ApiResponse } from '../lib/aurix/handlers';
import { handleTick } from '../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleTick(req, res);
}
