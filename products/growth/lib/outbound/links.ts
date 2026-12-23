import { capeLink } from "./practice-cape";
import { culpeoLink } from "./practice-culpeo";

export function capeLinked(): boolean {
  return capeLink() !== null;
}
export function culpeoLinked(): boolean {
  return culpeoLink() !== null;
}
