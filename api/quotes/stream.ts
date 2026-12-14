import type { ApiRequest, ApiResponse } from '../../lib/aurix/handlers';
import { handleQuotesStream } from '../../lib/aurix/handlers';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  await handleQuotesStream(req, res);
}
