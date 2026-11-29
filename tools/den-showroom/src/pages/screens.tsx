import { labUrl, LAB_SCREENS } from "../products";
import { Page, Section } from "../kit";
import type { PageProps } from "./index";

export function ScreensPage(_: PageProps) {
  return (
    <Page title="Lab screens" lede="The 16 reference screens of the v9 lab (a mock, never committed), the look the components are matched to by eye. They open from the lab's own server on port 3021.">
      <Section title="By product">
        <div className="fx-table-wrap">
          <table className="fx-table">
            <thead>
              <tr>
                <th>Screen</th>
                <th>Product</th>
                <th>Composition</th>
              </tr>
            </thead>
            <tbody>
              {LAB_SCREENS.map(([screen, product, composition]) => (
                <tr key={screen}>
                  <td>
                    <a className="sr-link" href={labUrl(screen)} target="_blank" rel="noreferrer">
                      {screen}
                    </a>
                  </td>
                  <td>{product}</td>
                  <td>{composition}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="fx-hint">
          The lab's interactive canon is{" "}
          <a className="sr-link" href={labUrl("canon")} target="_blank" rel="noreferrer">
            canon.html
          </a>
          .
        </p>
      </Section>
    </Page>
  );
}
