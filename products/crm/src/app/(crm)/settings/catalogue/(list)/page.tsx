import { Package, Plus, Tag, Upload } from "lucide-react";
import { formatCentimes } from "@/common/money";
import { ActionForm } from "@/components/action-form";
import { InlineEdit } from "@/components/inline-edit";
import { Badge, Field, LinkButton, Pager, Table, Td, Th } from "@/components/ui";
import { ModalFooter } from "@/components/modal";
import { Popup } from "@/components/popup";
import { CloseOnSave } from "../../close-on-save";
import { EmptyState } from "@brand/react/feedback";
import { db } from "@/db/client";
import { pageParam } from "@/lib/pager";
import { requireAdmin } from "@/lib/session";
import { getSettings } from "@/modules/settings/registry";
import { listBundles } from "@/modules/products/bundles";
import { countProducts, listPriceLists, listProducts } from "@/modules/products/service";
import { SettingsPageHeader, SettingsSection, SettingsStack } from "../../components";
import { SETTINGS_HEADS } from "../../heads";
import {
  createBundleAction,
  createPriceListAction,
  createProductAction,
  deletePriceListAction,
  deleteProductAction,
  deleteBundleAction,
  patchProductFieldAction,
  removeBundleItemAction,
  removePriceAction,
  setBundleItemAction,
  setPriceAction,
  updateBundleAction,
  updatePriceListAction,
  updateProductAction,
} from "../actions";
import { buttonClass, Select } from "@brand/react/controls";
import { RowActions } from "@brand/react/RowActions";

export const dynamic = "force-dynamic";

const inputCls = "fx-input";

/** The next free slot, not the member count — removing a line then adding one
 *  would otherwise reuse a position that is already taken. */
function nextPosition(items: Array<{ position: number }>): number {
  return items.reduce((max, item) => Math.max(max, item.position + 1), 0);
}

/** One screen of the catalogue, the same page size the other list screens use.
 *  The list was capped at 500 with no way past it, under a header that printed
 *  the capped number as the size of the catalogue — so a 2 134-row import was
 *  reported back as "500 products" and read as a failed import. */
const PAGE_SIZE = 100;

/** The ceiling on the bundle member picker, which is a `<select>` and so cannot
 *  be paged. It follows the search box instead; this is the point past which
 *  narrowing the search is the only way through. */
const PICKER_LIMIT = 500;

export default async function CataloguePage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; inactive?: string; page?: string }>;
}) {
  await requireAdmin();
  const { q, inactive, page: pageRaw } = await searchParams;
  const includeInactive = inactive === "1";
  const page = pageParam(pageRaw);
  const [lists, items, total, bundles, pickable, settings] = await Promise.all([
    listPriceLists(db, { includeInactive: true }),
    listProducts(db, {
      query: q,
      includeInactive,
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    countProducts(db, { query: q, includeInactive }),
    listBundles(db, { includeInactive: true }),
    // The bundle member picker follows the search box above. It used to offer
    // "the whole catalogue" on purpose, but the whole catalogue was whichever
    // 500 products came first by name and a <select> cannot be searched, so
    // anything after them could not be put into a bundle from the browser at
    // all. Its own query, because it never offers a withdrawn product and
    // because the list above is only one page.
    listProducts(db, { query: q, limit: PICKER_LIMIT }),
    getSettings(db),
  ]);
  const activeLists = lists.filter((l) => l.active);

  return (
    <div>
      <SettingsPageHeader
        icon={Package}
        {...SETTINGS_HEADS.catalogue}
        actions={
          <LinkButton href="/settings/catalogue/import" size="sm">
            <Upload className="size-3.5" aria-hidden />
            Import from a spreadsheet
          </LinkButton>
        }
      />

      <SettingsStack>
      <SettingsSection
        title="Price lists"
        description="Each list is quoted in one currency. One list is the default; it is the one a new quote starts from."
        flush
        actions={
          <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label="New price list" title="New price list" description="A list quotes in one currency; the first one becomes the default.">
            <ActionForm action={createPriceListAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
              <Field label="Name">
                <input name="name" required maxLength={120} placeholder="Medical: local" className={inputCls} />
              </Field>
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
                <Field label="Department">
                  <input name="department" maxLength={120} placeholder="Medical" className={inputCls} />
                </Field>
                <Field label="Currency">
                  {/* A <select> over the workspace's currencies, like every other
                      currency field in the product. This was the one free-text one,
                      and its placeholder said "ZAR" on an instance whose list is
                      USD, AED — so the field invited exactly the value the service
                      now refuses. */}
                  <Select name="currency" required defaultValue={settings.defaultCurrency}>
                    {settings.currencies.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
              <ModalFooter label="Add list" />
            </ActionForm>
          </Popup>
        }
      >
        {lists.length === 0 ? (
          <div className="p-5">
            <EmptyState
              fox="stretch"
              headingLevel={3}
              title="No price lists yet"
              hint="Add one with New price list; the first one becomes the default."
            />
          </div>
        ) : (
          <Table className="fx-table-stack table-fixed">
            <thead>
              <tr>
                <Th>Price list</Th>
                <Th className="w-[16%]">Currency</Th>
                <Th className="fx-col-secondary w-[16%]">Products</Th>
                <Th className="w-[16%]">Status</Th>
                <Th className="w-16">
                  <span className="sr-only">Actions</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {lists.map((list) => (
                <tr key={list.id}>
                  <Td className="fx-cell-primary">
                    <span className="block font-medium text-foreground sm:truncate">{list.name}</span>
                    <span className="fx-cell-sub max-sm:hidden">{list.department ?? ""}</span>
                  </Td>
                  <Td data-label="">{list.currency}</Td>
                  <Td className="fx-col-secondary text-xs text-muted-foreground tabular-nums">
                    {list.itemCount === 1 ? "1 product" : `${list.itemCount} products`}
                  </Td>
                  <Td>
                    {list.isDefault ? (
                      <Badge tone="accent">default</Badge>
                    ) : !list.active ? (
                      <Badge tone="neutral">inactive</Badge>
                    ) : null}
                  </Td>
                  <Td className="fx-cell-end text-right">
                    <RowActions
                      label={`Actions for ${list.name}`}
                      actions={[
                        {
                          label: "Make default",
                          hidden: list.isDefault || !list.active,
                          run: updatePriceListAction.bind(null, list.id, { isDefault: true }),
                        },
                        list.active
                          ? {
                              label: "Deactivate",
                              run: updatePriceListAction.bind(null, list.id, { active: false }),
                              confirm: {
                                title: `Deactivate “${list.name}”?`,
                                message: "It stops being offered for new prices and quotes. Reactivate it any time.",
                                confirmLabel: "Deactivate",
                                tone: "primary",
                              },
                            }
                          : { label: "Reactivate", run: updatePriceListAction.bind(null, list.id, { active: true }) },
                        {
                          label: "Delete",
                          tone: "danger",
                          run: deletePriceListAction.bind(null, list.id),
                          confirm: {
                            title: `Delete “${list.name}” and every price on it?`,
                            message: "Quotes already built from it keep their own lines.",
                            confirmLabel: "Delete",
                          },
                        },
                      ]}
                    />
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </SettingsSection>

        <SettingsSection
          title="Products"
          description={`${total === 1 ? "1 product" : `${total} products`}${q ? ` matching “${q}”` : ""}. Double-click a name, code, unit or description to correct it. Deleting a product leaves the quotes that used it intact; they keep the description and price they were sent with.`}
          flush
          actions={
            <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label="New product" title="New product" description="Something the company sells. Price it on a list once it is in.">
              <ActionForm action={createProductAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                <Field label="Name">
                  <input name="name" required maxLength={200} placeholder="Centrifuge 5810 R" className={inputCls} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Code">
                    <input name="sku" maxLength={60} placeholder="EP-5810R" className={inputCls} />
                  </Field>
                  <Field label="Unit">
                    <input name="unit" maxLength={40} placeholder="each" className={inputCls} />
                  </Field>
                </div>
                {/* `createProductAction` has always read a description; no form
                    ever sent one, so the only way to get one onto a product was
                    the importer. */}
                <Field label="Description">
                  <input name="description" maxLength={2000} className={inputCls} />
                </Field>
                <ModalFooter label="Add product" />
              </ActionForm>
            </Popup>
          }
        >
          <form method="get" className="flex flex-wrap items-center gap-3 border-b border-border/60 px-5 py-3">
            <input
              name="q"
              defaultValue={q ?? ""}
              placeholder="Search by name, code or description"
              aria-label="Search products"
              className={`${inputCls} min-w-0 flex-1 basis-64`}
            />
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" name="inactive" value="1" defaultChecked={includeInactive} className="size-4 accent-[var(--fx-accent-fill)]" />
              <span>Include withdrawn</span>
            </label>
            <button type="submit" className={buttonClass({ size: "sm" })}>
              Search
            </button>
          </form>

          {items.length === 0 ? (
            // The house empty state, and the three branches kept apart: a
            // search that matched nothing, a page past the end of the list, and
            // a catalogue nobody has filled in yet are three different problems
            // with three different ways out. `filtered` is what turns the fox
            // from asleep to searching.
            <div className="p-5">
              {q ? (
                <EmptyState
                  filtered
                  headingLevel={3}
                  title="No products match"
                  hint={`Nothing matching “${q}”.`}
                  action={
                    <LinkButton href="/settings/catalogue" size="sm">
                      Show everything
                    </LinkButton>
                  }
                />
              ) : page > 1 ? (
                <EmptyState
                  filtered
                  headingLevel={3}
                  title="Nothing on this page"
                  hint={`The catalogue holds ${total === 1 ? "1 product" : `${total} products`}.`}
                  action={
                    <LinkButton href="/settings/catalogue" size="sm">
                      Back to the first page
                    </LinkButton>
                  }
                />
              ) : (
                <EmptyState
                  fox="stretch"
                  headingLevel={3}
                  title="The catalogue is empty"
                  hint="Add a product with New product, or import a list."
                />
              )}
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {items.map((product) => (
                <li key={product.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-3.5">
                  <div className="min-w-0 flex-1 basis-72">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <InlineEdit
                        className="text-sm font-semibold"
                        value={product.name}
                        label="name"
                        action={patchProductFieldAction.bind(null, product.id, "name")}
                      />
                      {!product.active ? <Badge tone="neutral">withdrawn</Badge> : null}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <InlineEdit
                        value={product.sku}
                        label="code"
                        placeholder="code"
                        action={patchProductFieldAction.bind(null, product.id, "sku")}
                      />
                      {" · "}
                      <InlineEdit
                        value={product.unit}
                        label="unit"
                        placeholder="each"
                        action={patchProductFieldAction.bind(null, product.id, "unit")}
                      />
                    </p>
                    {/* The description has never been on this screen at all,
                        even though the search box searches it and a quote
                        line falls back to it. Rendering it is what gives the
                        editor something to hang on. */}
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      <InlineEdit
                        value={product.description}
                        label="description"
                        placeholder="description"
                        action={patchProductFieldAction.bind(null, product.id, "description")}
                      />
                    </p>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:justify-end">
                    {product.prices.map((price) => (
                      <span
                        key={price.priceListId}
                        className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-0.5 text-xs"
                      >
                        <span className="text-muted-foreground">{price.priceListName}</span>
                        <span className="font-semibold tabular-nums">
                          {formatCentimes(price.unitPriceCentimes, price.currency)}
                        </span>
                      </span>
                    ))}

                    {activeLists.length === 0 ? null : (
                      <Popup
                        variant="link"
                        icon={<Tag className="size-3" aria-hidden />}
                        label="Set price"
                        title={`Price ${product.name}`}
                        description="Its price on one list. Setting it again replaces it; quotes already built keep their lines."
                      >
                        <form action={setPriceAction} className="space-y-4">
                          <input type="hidden" name="productId" value={product.id} />
                          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
                            <Field label="Price list">
                              <Select name="priceListId" aria-label={`Price list for ${product.name}`}>
                                {activeLists.map((list) => (
                                  <option key={list.id} value={list.id}>
                                    {list.name} ({list.currency})
                                  </option>
                                ))}
                              </Select>
                            </Field>
                            <Field label="Price">
                              <input
                                name="amount"
                                type="number"
                                step="0.01"
                                min="0"
                                required
                                placeholder="0.00"
                                aria-label={`Price for ${product.name}`}
                                className={inputCls}
                              />
                            </Field>
                          </div>
                          <ModalFooter label="Set price" />
                          <CloseOnSave />
                        </form>
                      </Popup>
                    )}
                  </div>

                  <RowActions
                    label={`Actions for ${product.name}`}
                    actions={[
                      product.active
                        ? {
                            label: "Withdraw",
                            run: updateProductAction.bind(null, product.id, false),
                            confirm: {
                              title: `Withdraw “${product.name}”?`,
                              message: "It keeps its prices and bundle places but is no longer offered. Reinstate it any time.",
                              confirmLabel: "Withdraw",
                              tone: "primary",
                            },
                          }
                        : { label: "Reinstate", run: updateProductAction.bind(null, product.id, true) },
                      ...product.prices.map((price) => ({
                        label: `Remove from ${price.priceListName}`,
                        tone: "danger" as const,
                        run: removePriceAction.bind(null, price.priceListId, product.id),
                        confirm: {
                          title: `Remove “${product.name}” from ${price.priceListName}?`,
                          message: "Its price on that list goes. Quotes already built keep their lines.",
                          confirmLabel: "Remove",
                        },
                      })),
                      {
                        label: "Delete",
                        tone: "danger",
                        run: deleteProductAction.bind(null, product.id),
                        confirm: {
                          title: `Delete “${product.name}”?`,
                          message: "It comes off every price list and every bundle. Withdrawing it instead keeps both.",
                          confirmLabel: "Delete",
                        },
                      },
                    ]}
                  />
                </li>
              ))}
            </ul>
          )}

          {/* Only when there is a page to turn to. */}
          {total > PAGE_SIZE ? (
            <div className="border-t border-border/60 px-5 py-3">
              <Pager
                path="/settings/catalogue"
                param="page"
                page={page}
                pageSize={PAGE_SIZE}
                total={total}
                shown={items.length}
              />
            </div>
          ) : null}
        </SettingsSection>

        <SettingsSection
          title="Bundles"
          description="A named set of products that expands into quote lines. A bundle carries no price of its own; it is priced by whichever list the quote is built from, at the moment it is added."
          flush
          actions={
            <Popup variant="primary" icon={<Plus className="size-3.5" aria-hidden />} label="New bundle" title="New bundle" description="Name it, then add products to it.">
              <ActionForm action={createBundleAction} closeDialogOnSuccess messageAt="end" className="space-y-4">
                <Field label="Name">
                  <input name="name" required maxLength={120} placeholder="Lab starter pack" className={inputCls} />
                </Field>
                <Field label="Description">
                  <input name="description" maxLength={2000} className={inputCls} />
                </Field>
                <ModalFooter label="Add bundle" />
              </ActionForm>
            </Popup>
          }
        >
          {bundles.length === 0 ? (
            <div className="p-5">
              <EmptyState
                fox="stretch"
                headingLevel={3}
                title="No bundles yet"
                hint="Create one with New bundle, then add products to it."
              />
            </div>
          ) : (
            <ul className="divide-y divide-border/60">
              {bundles.map((bundle) => (
                <li key={bundle.id} className="px-5 py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="min-w-0 flex-1 basis-64">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold">{bundle.name}</span>
                        {!bundle.active ? <Badge tone="neutral">inactive</Badge> : null}
                        <span className="text-xs text-muted-foreground">
                          {bundle.items.length === 1 ? "1 line" : `${bundle.items.length} lines`}
                        </span>
                      </div>
                      {bundle.description ? (
                        <p className="mt-0.5 text-xs text-muted-foreground">{bundle.description}</p>
                      ) : null}
                    </div>
                    {pickable.length === 0 ? (
                      // An empty picker used to remove the Add-line form with no
                      // explanation. Now that the picker follows the search box
                      // that is reachable by mistyping the search, so it says so
                      // rather than quietly taking the form away.
                      q ? (
                        <p className="text-xs text-muted-foreground">
                          No product matches “{q}”: clear the search above to add a line.
                        </p>
                      ) : null
                    ) : (
                      <Popup
                        icon={<Plus className="size-3.5" aria-hidden />}
                        label="Add line"
                        title={`Add a line to ${bundle.name}`}
                        description="A product and how many of it; the position keeps your order."
                      >
                        <form action={setBundleItemAction} className="space-y-4">
                          <input type="hidden" name="bundleId" value={bundle.id} />
                          <Field label="Product">
                            <Select name="productId" aria-label={`Product to add to ${bundle.name}`}>
                              {pickable.map((product) => (
                                <option key={product.id} value={product.id}>
                                  {product.name}
                                  {product.sku ? ` (${product.sku})` : ""}
                                </option>
                              ))}
                            </Select>
                          </Field>
                          {/* The picker follows the Products search box, which is in
                              a different section further up the page — so a search
                              left in that box quietly shortens this list to match.
                              The empty case already says so; this is the case where
                              it still offers something, just not everything. */}
                          {q ? (
                            <p className="text-xs text-muted-foreground">Showing only products matching “{q}”.</p>
                          ) : null}
                          <div className="grid grid-cols-2 gap-4">
                            <Field label="Quantity">
                              <input
                                name="quantity"
                                type="number"
                                step="0.001"
                                min="0.001"
                                defaultValue="1"
                                required
                                aria-label={`Quantity for ${bundle.name}`}
                                className={inputCls}
                              />
                            </Field>
                            <Field label="Position">
                              <input
                                name="position"
                                type="number"
                                step="1"
                                min="0"
                                defaultValue={nextPosition(bundle.items)}
                                aria-label={`Position in ${bundle.name}`}
                                className={inputCls}
                              />
                            </Field>
                          </div>
                          <ModalFooter label="Add line" />
                          <CloseOnSave />
                        </form>
                      </Popup>
                    )}
                    <RowActions
                      label={`Actions for ${bundle.name}`}
                      actions={[
                        bundle.active
                          ? {
                              label: "Deactivate",
                              run: updateBundleAction.bind(null, bundle.id, false),
                              confirm: {
                                title: `Deactivate the “${bundle.name}” bundle?`,
                                message: "It stops being offered on quotes. Reactivate it any time.",
                                confirmLabel: "Deactivate",
                                tone: "primary",
                              },
                            }
                          : { label: "Reactivate", run: updateBundleAction.bind(null, bundle.id, true) },
                        {
                          label: "Delete",
                          tone: "danger",
                          run: deleteBundleAction.bind(null, bundle.id),
                          confirm: {
                            title: `Delete the “${bundle.name}” bundle?`,
                            message: "The products stay in the catalogue.",
                            confirmLabel: "Delete",
                          },
                        },
                      ]}
                    />
                  </div>

                  {bundle.items.length > 0 ? (
                    <ol className="mt-3 divide-y divide-border/50 rounded-lg border border-border/70">
                      {bundle.items.map((item) => (
                        <li key={item.productId} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                          <span className="w-14 shrink-0 text-right font-mono text-xs text-muted-foreground tabular-nums">
                            × {item.quantity}
                          </span>
                          <span className={item.active ? "min-w-0 flex-1 truncate" : "min-w-0 flex-1 truncate text-muted-foreground line-through"}>
                            {item.name}
                            {item.sku ? <span className="ml-2 text-xs text-muted-foreground">{item.sku}</span> : null}
                          </span>
                          {!item.active ? <Badge tone="warning">withdrawn</Badge> : null}
                          <RowActions
                            size="xs"
                            label={`Actions for ${item.name}`}
                            actions={[
                              {
                                label: "Remove from bundle",
                                tone: "danger",
                                run: removeBundleItemAction.bind(null, bundle.id, item.productId),
                                confirm: {
                                  title: `Remove “${item.name}” from ${bundle.name}?`,
                                  message: "The product stays in the catalogue.",
                                  confirmLabel: "Remove",
                                },
                              },
                            ]}
                          />
                        </li>
                      ))}
                    </ol>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </SettingsSection>
      </SettingsStack>
    </div>
  );
}
