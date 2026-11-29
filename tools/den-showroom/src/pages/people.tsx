import { useState } from "react";
import { Avatar, AvatarStack } from "@brand/react/Avatar";
import { IconButton } from "@brand/react/controls";
import { List, ListItem } from "@brand/react/List";
import { hueFor, resolvePersonHues } from "@brand/react/person-hues";
import { PersonHueSurface } from "@brand/react/PersonHueSurface";
import { Page, Section, Specimen } from "../kit";
import type { PageProps } from "./index";

const PEOPLE: Array<[string, string, string]> = [
  ["Dana Whitfield", "dana@northwind.example", "the user, on the rail"],
  ["Priya Raman", "p.raman@lumenworks.example", "signer 1"],
  ["Tobias Kerr", "t.kerr@northwind.example", "signer 2"],
  ["Marcus Ellery", "m.ellery@northwind.example", "address book"],
  ["Ines Moreau", "i.moreau@harborlytics.example", "address book"],
  ["Samuel Achterberg", "s.achterberg@harborlytics.example", "address book"],
];

const WHY = { kept: "keeps their stored hue", taken: "moves: their stored hue is taken", twin: "moves: their stored hue's near twin is taken", shared: "shares: all five hues are in use" } as const;

export function PeoplePage(_: PageProps) {
  const [order, setOrder] = useState([1, 2, 3, 4, 5, 0]);
  const resolved = resolvePersonHues(order.map((i) => ({ id: PEOPLE[i]![1] })));
  const move = (k: number, d: -1 | 1) =>
    setOrder((o) => {
      const next = [...o];
      [next[k], next[k + d]] = [next[k + d]!, next[k]!];
      return next;
    });
  const shared = resolved.filter((r) => r.reason === "shared").length;
  return (
    <Page
      title="Person colours"
      lede="A person's hue is stored on their record, once, and is the same in every product. On one surface no two people share a hue: in order of prominence each keeps their stored hue unless someone earlier holds it or its near twin (green and jade), then takes the first free hue. Six people and five hues: the least prominent shares. Identity never relies on colour alone."
    >
      <Section title="One surface, in order of prominence" lede="Corsac's builder: the signers first, then the address book, then the user on the rail. Move people up and down.">
        <div className="fx-card" style={{ padding: 8 }}>
          <List label="People in order of prominence" variant="dense">
            {order.map((i, k) => {
              const [name, id, role] = PEOPLE[i]!;
              const r = resolved[k]!;
              return (
                <ListItem key={id} title={name} lead={<Avatar name={name} hue={r.hue} size="md" />} sub={`Stored hue ${r.stored}; here ${r.hue}: ${WHY[r.reason]}`} meta={role} trail={<span className="sr-row" style={{ gap: 4 }}>
                    <IconButton aria-label={`Move ${name} up`} disabled={k === 0} onClick={() => move(k, -1)}>
                      ↑
                    </IconButton>
                    <IconButton aria-label={`Move ${name} down`} disabled={k === order.length - 1} onClick={() => move(k, 1)}>
                      ↓
                    </IconButton>
                  </span>} />
              );
            })}
          </List>
        </div>
        <p className="fx-hint" aria-live="polite">
          {order.length} people, five hues: {shared ? `${shared} shares, the least prominent` : "nobody shares"}.
        </p>
      </Section>
      <Section title="The five hues" lede="Azure, jade, rose, bronze and green, on their soft grounds. Under v9 an avatar given no hue maps its name hash onto the five, never the accent rotation.">
        <div className="sr-row">
          {(["azure", "jade", "rose", "bronze", "green"] as const).map((hue) => (
            <Specimen key={hue} caption={hue}>
              <div className="sr-row">
                <Avatar name="Ada Lovelace" hue={hue} size="lg" />
                <Avatar name="Grace Hopper" hue={hue} size="md" />
                <Avatar name="Alan Turing" hue={hue} size="sm" />
              </div>
            </Specimen>
          ))}
        </div>
        <Specimen caption="A stack, each face its resolved hue">
          <AvatarStack
            people={resolvePersonHues(PEOPLE.map(([, id]) => ({ id }))).map((r, i) => ({ name: PEOPLE[i]![0], hue: r.hue }))}
            max={5}
            size="md"
          />
        </Specimen>
        <Specimen caption="PersonHueSurface: three people whose stored hue is the same, on one page">
          <PersonHueSurface>
            <div className="sr-row">
              {PEOPLE.slice(1, 4).map(([name, id]) => <Avatar key={id} name={name} hue="azure" person={id} size="md" />)}
            </div>
          </PersonHueSurface>
        </Specimen>
        <p className="fx-hint">The stored hue defaults to a hash of a stable id (hueFor): {PEOPLE.slice(0, 3).map(([n, id]) => `${n} is ${hueFor(id)}`).join(", ")}.</p>
      </Section>
    </Page>
  );
}
