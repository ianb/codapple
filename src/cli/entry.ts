// The `codapple` command's entry (bin/codapple.js loads this through tsx).
import { main, reportError } from "./main.js";

try {
  await main(process.argv.slice(2));
} catch (error) {
  reportError(error);
}
