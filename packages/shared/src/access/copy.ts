/**
 * Suite access vocabulary: markup per product, words here. Hard-coding one of
 * these labels in a product (or mirroring into next-intl) fails the parity tests.
 */

import type { MemberStatus, Role } from "./membership.ts";
import type { SpaceRight } from "./spaces.ts";
import type { Visibility } from "./visibility.ts";

export interface LevelCopy {
  label: string;
  /** Short form for badges and chips — lives here so products don't improvise one. */
  chip: string;
  blurb: string;
  audience: string;
}

/**
 * `private`'s "nobody else" is a promise `canView` keeps: not the people who manage the product, and not the suite's
 * Owner. The middle level is stored as `admins` and read as "managers": inside a product the word "admin" is not
 * used (product owner); the one admin is the Owner, in Codefox Admin.
 */
export const VISIBILITY_COPY: Readonly<Record<Visibility, LevelCopy>> = {
  org: {
    label: "Share with members",
    chip: "Everyone",
    blurb: "Everyone in your organization can open this.",
    audience: "Visible to every member of your organization.",
  },
  admins: {
    label: "Share with managers only",
    chip: "Managers",
    blurb: "People who can manage this product can open this. Other members cannot.",
    audience: "Visible to you, the people who can manage this product, and anyone named on it.",
  },
  private: {
    label: "Private",
    chip: "Private",
    blurb: "Only you and the people named on it.",
    audience: "Visible to you and anyone named on it. Not to managers, and not to the Owner.",
  },
};

export const VISIBILITY_FIELD = {
  label: "Who can see this",
  help: "People named on this, such as invitees and recipients, can always open it, whichever level you pick.",
  columnLabel: "Sharing",
  anyLevel: "Any sharing level",
} as const;

/**
 * A person's level in one product. The stored words stay `admin` and `member`; what a person reads is what the
 * level lets them do. People and their levels are given in Codefox Admin, by the Owner.
 */
export const ROLE_COPY: Readonly<Record<Role, LevelCopy>> = {
  admin: {
    label: "Can manage",
    chip: "Manager",
    blurb: "Sets the product up for the team and sees the team's work.",
    audience: "Can see everything shared with managers, and change how the product is set up.",
  },
  member: {
    label: "Can use",
    chip: "Member",
    blurb: "Does their own work in the product.",
    audience: "Sees what is shared with members, plus their own work.",
  },
};

export const STATUS_COPY: Readonly<Record<MemberStatus, LevelCopy>> = {
  active: {
    label: "Active",
    chip: "Active",
    blurb: "Can sign in and use the product.",
    audience: "Signed in and working.",
  },
  invited: {
    label: "Invited",
    chip: "Invited",
    blurb: "Sent an invitation, has not signed in yet.",
    audience: "Has been emailed an invitation that is still open.",
  },
  deactivated: {
    label: "Deactivated",
    chip: "Off",
    blurb: "Cannot sign in. Their work and history are kept.",
    audience: "Switched off. Nothing they created has been deleted.",
  },
};

/** A space's rights (Library). Verbs, so "manager" is never read as an org role. */
export const SPACE_RIGHT_COPY: Readonly<Record<SpaceRight, LevelCopy>> = {
  read: {
    label: "Can read",
    chip: "Read",
    blurb: "Reads every page in the space.",
    audience: "Can open every page in this space and its history.",
  },
  edit: {
    label: "Can edit",
    chip: "Edit",
    blurb: "Writes pages and accepts proposals.",
    audience: "Can also write and restore pages, accept proposals and share a page.",
  },
  manage: {
    label: "Can manage",
    chip: "Manage",
    blurb: "Decides who is in the space and how it works.",
    audience: "Can also change who is in this space, what each person can do, and its settings.",
  },
};

/** A space's members surface: its refusals, phrased as the way out. */
export const SPACE_MEMBERSHIP_COPY = {
  lastHumanManager: "This is the only person managing this space. Make someone else a manager first.",
  lastHumanManagerRow: "Only person managing",
  noHumanManager: "Every space needs a person managing it. An agent can manage beside one, never alone.",
} as const;

/**
 * The word under a person's name for the level they hold (the account block of a rail, a roster chip): "Manager" or
 * "Member", never the stored word. A word this list does not know is shown as it is.
 */
export function levelChip(role: string): string {
  return (ROLE_COPY as Record<string, { chip: string } | undefined>)[role]?.chip ?? role;
}

/** The word under the suite's Owner's name in every product's rail, whatever their level in that product. */
export const OWNER_CHIP = "Owner";

/**
 * What the rail's account block calls the signed-in person: "Owner" for the suite's Owner, whose grant in a product
 * is only how Admin lets them manage it, else their level there (`levelChip`). The suite rail applies the first half
 * itself: an `account` carrying `owner: true` (`AccountFace.owner`) reads `OWNER_CHIP` over the role it was given, so
 * a product that hands the rail Admin's face agrees with every other.
 */
export function accountChip(role: string, owner: boolean): string {
  return owner ? OWNER_CHIP : levelChip(role);
}

/** People/Organization surface copy, including the one last-admin refusal. */
export const MEMBERSHIP_COPY = {
  peopleTitle: "People",
  peopleBlurb: "Who can sign in, and what they can do.",
  membersTitle: "Members",
  invitesTitle: "Pending invitations",
  invitesEmpty: "No invitations are waiting to be accepted.",

  inviteTitle: "Invite someone",
  inviteBlurb: "They will get an email with a link to set up their account.",
  inviteEmailLabel: "Email address",
  inviteRoleLabel: "Level",
  inviteSubmit: "Send invitation",
  inviteSent: "Invitation sent.",
  inviteRevoke: "Revoke",
  inviteRevoked: "Invitation revoked.",

  columnPerson: "Person",
  columnEmail: "Email",
  columnRole: "Level",
  columnStatus: "Status",
  columnJoined: "Joined",

  roleChange: "Change level",
  promote: "Let them manage",
  demote: "Can use only",
  deactivate: "Deactivate",
  reactivate: "Reactivate",

  lastAdmin: "This is the only person who can manage this product. Give someone else that level first.",
  lastAdminRow: "Only manager",
  selfNote: "You",

  deactivateConfirm:
    "They will be signed out everywhere and will not be able to sign back in. Nothing they created is deleted.",
} as const;

/** Every product shows these fields, in this order, even where not yet editable. */
export const ORGANIZATION_COPY = {
  title: "Company",
  blurb: "Your company's name and its defaults here.",
  nameLabel: "Name",
  domainLabel: "Verified domain",
  domainHelp: "People with an email on this domain can be invited.",
  memberCountLabel: "Members",
  defaultSharingLabel: "Default sharing for new items",
  defaultSharingHelp: "The level new items start at. Anyone can change an item afterwards.",
  save: "Save changes",
  saved: "Saved.",
} as const;

export const SHARE_GRANT_COPY = {
  title: "Shared with",
  blurb: "People you add can open this. They get to view it, nothing more.",
  /**
   * What a share does not do, in each product's own words: a Corsac share is not a place in the signing order, an
   * Arctic share is not an invitation to the call. Both keep the "view access only" promise the arms enforce.
   */
  readerNote: {
    arctic: "A share grants view access only. It does not invite someone to the meeting or let them change it.",
    corsac: "A share grants view access only. It does not make someone a signer or an invitee.",
  },
  empty: "Not shared with anyone yet.",
  addLabel: "Add people",
  addPlaceholder: "Name or email address",
  inviteHint: "Not in your organization? Share by email address.",
  add: "Share",
  /** Screen-reader prefix, e.g. "Remove ada@x.com". */
  remove: "Remove",
} as const;

export const LINK_SHARING_COPY = {
  title: "Link sharing",
  off: "Only people you add can open this.",
  on: "Anyone with this link can view.",
  anyoneNote:
    "Anyone who has the link can open this without signing in. Revoke it to cut off access.",
  /**
   * The same link on a server behind a shared password (a standalone install's edge gate): the recipient needs no
   * account, but still has to get past the password, so "without signing in" would be a promise the box breaks.
   */
  gatedNote:
    "Anyone who has the link and this server\u2019s password can open this, with no account here. Revoke it to cut off access.",
  enable: "Create link",
  copy: "Copy link",
  copied: "Copied",
  revoke: "Revoke link",
  revoked: "Link revoked. The old link no longer works.",
  expiryLabel: "Link expires",
  noExpiry: "Never",
  expired: "This link has expired.",
} as const;

export const SHARING_COPY = {
  title: "Sharing",
  blurb: "How new items are shared, and who can widen them.",
  /** Fennec: no per-record ladder by design. */
  alwaysOrgNote: "Records here are visible to every member of your organization.",
  /** Fennec, beside it: where the levels do apply. Each names only the products the instance is connected to. */
  suiteNote: {
    arctic: "Sharing levels apply to meetings in Arctic.",
    corsac: "Sharing levels apply to documents in Corsac Sign.",
    both: "Sharing levels apply to meetings in Arctic and documents in Corsac Sign.",
  },
} as const;

/**
 * The note in the Server part of a product's settings while Admin is connected (decision 5 of
 * the settings ruling): server settings are shown in one place, Admin's Workspace setup, and a
 * product's own page keeps only what is its own to run. One wording for every product; each draws it with the
 * library's `Alert` and nothing when Admin is not connected.
 */
export const SERVER_SETUP_COPY = {
  title: "Foxden Admin shows the whole server\u2019s setup",
  body: "Sign-in, email, AI and the links between products are set up once for every product on this server. Foxden Admin lists what is set up, what is missing and how to set it up.",
  link: "Open Server in Foxden Admin",
} as const;
