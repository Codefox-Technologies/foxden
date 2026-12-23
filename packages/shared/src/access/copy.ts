/** A product takes these labels from here; hard-coding one, or copying it into next-intl, fails the parity tests. */

import type { MemberStatus, Role } from "./membership.ts";
import type { SpaceRight } from "./spaces.ts";
import type { Visibility } from "./visibility.ts";

export interface LevelCopy {
  label: string;
  /** Short form for badges and chips. */
  chip: string;
  blurb: string;
  audience: string;
}

/**
 * `private` excludes even the people who manage the product and the suite's Owner, as `canView` does. The level
 * stored as `admins` reads "managers": no product's copy says "admin".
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

/** A person's level in one product. The stored words stay `admin` and `member`; a screen never shows them. */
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

export const SPACE_MEMBERSHIP_COPY = {
  lastHumanManager: "This is the only person managing this space. Make someone else a manager first.",
  lastHumanManagerRow: "Only person managing",
  noHumanManager: "Every space needs a person managing it. An agent can manage beside one, never alone.",
} as const;

/** A stored level as the word a person reads. An unknown word is shown as it is. */
export function levelChip(role: string): string {
  return (ROLE_COPY as Record<string, { chip: string } | undefined>)[role]?.chip ?? role;
}

/** Shown for the suite's Owner in every product, whatever their level there. */
export const OWNER_CHIP = "Owner";

/**
 * "Owner" for the suite's Owner, whose grant in a product only lets them manage it, else `levelChip`. The suite
 * rail applies the first half itself for an `account` with `owner: true`.
 */
export function accountChip(role: string, owner: boolean): string {
  return owner ? OWNER_CHIP : levelChip(role);
}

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
  /** What a share does not do, in each product's own words. Both keep the "view access only" promise. */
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
   * For a server behind a shared password: the recipient still has to pass it, so never promise "without signing
   * in".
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

/** The Server part of a product's settings while Admin is connected; draw nothing when it is not. */
export const SERVER_SETUP_COPY = {
  title: "Foxden Admin shows the whole server\u2019s setup",
  body: "Sign-in, email, AI and the links between products are set up once for every product on this server. Foxden Admin lists what is set up, what is missing and how to set it up.",
  link: "Open Server in Foxden Admin",
} as const;

/**
 * Where a server setting is changed, to end a sentence: Admin's page while connected, else the commands. `product`
 * is the id the command takes.
 */
export function serverSettingPlace(inAdmin: boolean, name: string, product: string): string {
  return inAdmin
    ? `in Foxden Admin, under Products, ${name}, Settings, and restart it there`
    : `with foxden config edit --product ${product}, then foxden restart --product ${product}`;
}
