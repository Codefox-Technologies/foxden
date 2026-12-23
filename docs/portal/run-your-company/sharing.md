---
title: Sharing levels
type: concept
order: 40
who: Everyone
mode: both
---

# Sharing levels

This page explains who in your company can open an item inside an app, such as a meeting in Arctic or a document in
Corsac. Every app that shares items uses the same three levels, so a level means the same thing wherever you meet
it.

A sharing level is set on each item, inside the app. Foxden Admin does not set it. Admin decides who can use an app
and at which level (see [Give people access to the apps](/run-your-company/people)); the sharing level then decides
which of those people can open one item.

## The three levels

The picker is called **Who can see this** in most apps and lists the levels widest first.

| Level | Shown as | Who can open the item |
|---|---|---|
| **Share with members** | Everyone | Everyone in your company who can use the app. |
| **Share with managers only** | Managers | You, the people who **can manage** the app, and anyone named on the item. |
| **Private** | Private | You and anyone named on the item. Not managers, and not the Owner. |

Two apps word the picker their own way. Arctic names the levels on a meeting by who they reach: **Everyone at** your
company, **You and the managers at** your company, and **Only you**. In Vulpes the picker on a space is called
**Who can open it**, and shows the levels by their short names: **Everyone**, **Managers** and **Private**.

**People named on an item can always open it**, whichever level you pick: the guests of a meeting, the recipients of
a document. A level never takes access away from them.

## Private stays private

An Owner can manage every app, so an Owner sees what is shared with members and with managers. An Owner does not see
private items. Nobody does, except the person who made the item and the people named on it. There is no override for
people who manage an app or for the Owner, in any app.

This is a promise to the people who use the apps: a note they keep private is not read by whoever runs the server's
console.

## Sharing one item with more people

Arctic and Corsac can widen one item beyond its level without changing the level:

- **Shared with**: add people by name or email address. They can view the item, nothing more. In Arctic a share does
  not invite someone to the meeting; in Corsac it does not make someone a signer.
- **Link sharing**: create a link, and anyone who has it can view the item without signing in. Select
  **Revoke link** to cut off access; the old link stops working. A link can have an expiry date.

## Where the levels apply, and how new items start

| App | What has a level | A new item starts at | Who changes the default |
|---|---|---|---|
| Arctic | Each meeting | **Private** | People who can manage Arctic, in Arctic's **Settings** › **Company**, under **Default sharing for new items** |
| Corsac | Each document | **Share with managers only** | People who can manage Corsac, in Corsac's **Settings** › **Signing** |
| Vulpes | Each space | The default of the space's type: **Private** for team spaces, **Share with members** for client and company spaces | People who can manage Vulpes, in the space type's settings |
| Sechura | Each board | **Everyone in the workspace** | Nobody: whoever makes a board picks its level, and changes it later under **Who can see it** in the board's settings |
| Fennec | No per-record level | Records are visible to everyone who can use Fennec | Nobody: this is how Fennec works |

Pampas, Culpeo, Cape and Swift do not use sharing levels.

Changing a default only changes how new items start. Items that already exist keep their own level.

In Vulpes, a space also has members. Each member holds a right in that space: **Can read**, **Can edit** or
**Can manage**. A member reaches the space whatever its sharing level.

## Related pages

- [Give people access to the apps](/run-your-company/people): who can use and who can manage each app.
- [Arctic](/apps/arctic/), [Corsac](/apps/corsac/) and [Vulpes](/apps/library/): sharing an item in each app.
- [Identity and access](/how-it-works/identity-and-access): how sign-in, levels and sharing fit together.
