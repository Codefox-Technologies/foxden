/** Import-free: the client form reads it. */
export const REAUTH_TEXT = "Confirm it's you first, then try again.";

export const notListed = (inAdmin: boolean) => inAdmin
  ? "Somebody not listed? An Owner gives them access in Foxden Admin, and they are listed once they have signed in here."
  : "Somebody not listed? A manager adds them in Settings, People.";

/** Either they have not opened that app yet, or they may not. */
export const noPlaceIn = (place: string, inAdmin: boolean) =>
  `${place} doesn't know you yet. Open ${place} once, then come back. If it won't let you in, ask ${inAdmin ? "an Owner to give it to you in Foxden Admin" : "a manager there to add you"}.`;

/** The other app holds a different secret. */
export const refusedBy = (place: string) => `${place} is not accepting this workspace. A manager should ask an Owner to check the connection.`;
