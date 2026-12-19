// Detached by `playtest up --local` (light): stops the server and the API once the client closes.
import { watchClient } from './local.mjs';

await watchClient(JSON.parse(process.argv[2]));
