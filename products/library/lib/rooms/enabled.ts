/**
 * Whether rooms (design §11) are drawn and served. True since phase 2's rooms work built them: it says
 * whether the code exists, so it is not an operator setting. While it was false the rail had no Rooms
 * row and /rooms answered 404.
 */
export function roomsEnabled(): boolean {
  return true;
}
