"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, type CSSProperties } from "react";
import { TYPE_ICONS, TYPE_LABELS } from "@/components/builder/FieldPalette";
import PdfPages from "@/components/pdf/PdfPages";
import type { FieldType } from "@/lib/documents/field-types";
import type { RoleSummary } from "@/lib/documents/template-view";
import { SignerTile } from "@/packages/brand/react/Builder";
import { Chip } from "@/packages/brand/react/controls";
import { Icon } from "@/packages/brand/react/icons";
import type { PersonHue } from "@/packages/brand/react/person-hues";
import styles from "@/components/dashboard/template.module.css";

interface PreviewField {
  id: string;
  recipientId: string;
  type: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  required: boolean;
  label: string | null;
}

const typeLabel = (type: string) => TYPE_LABELS[type as FieldType] ?? type;

export function TemplatePages({
  docId,
  title,
  fields,
  hues,
}: {
  docId: string;
  title: string;
  fields: PreviewField[];
  hues: Record<string, PersonHue>;
}) {
  return (
    <PdfPages
      flow={false}
      pdfUrl={`/api/documents/${docId}/pdf`}
      label={title}
      overlay={(page, vp) =>
        // Hidden from assistive technology: the roles list says every field in words.
        <div aria-hidden="true">
          {fields
            .filter((f) => f.page === page)
            .map((f) => {
              const hue = hues[f.recipientId] ?? "azure";
              return (
                <span
                  key={f.id}
                  className={f.required ? styles.field : `${styles.field} ${styles.optional}`}
                  style={
                    {
                      left: f.x * vp.width,
                      top: f.y * vp.height,
                      width: f.w * vp.width,
                      height: f.h * vp.height,
                      fontSize: Math.max(9, Math.min(Math.round(f.h * vp.height * 0.5), 13)),
                      "--field-mark": `var(--fx-person-${hue}-mark)`,
                      "--field-soft": `var(--fx-person-${hue}-soft)`,
                      "--field-ink": `var(--fx-person-${hue}-ink)`,
                    } as CSSProperties
                  }
                >
                  {f.label || typeLabel(f.type)}
                </span>
              );
            })}
        </div>
      }
    />
  );
}

export function TemplateRoles({ roles, hues }: { roles: RoleSummary[]; hues: Record<string, PersonHue> }) {
  return (
    <div className={styles.roles}>
      {roles.map((r) => (
        <SignerTile
          key={r.id}
          name={r.roleName}
          detail={r.duty}
          hue={hues[r.id] ?? "azure"}
          fields={r.fields.map((f) => ({
            label: f.count > 1 ? `${f.count} ${typeLabel(f.type)}` : typeLabel(f.type),
            icon: <Icon name={TYPE_ICONS[f.type]} />,
          }))}
          actions={
            r.missingFields ? (
              <Chip size="sm" tone="warning" icon={<Icon name="alert" />}>
                No fields yet
              </Chip>
            ) : undefined
          }
        />
      ))}
    </div>
  );
}

/**
 * A template reached from the bell, search or a pasted link has no `?kind=template`, which the rail reads. Set
 * it with the router: `useSearchParams` never hears of a bare `history.replaceState`.
 */
export function TemplateKind() {
  const router = useRouter();
  const pathname = usePathname();
  const kind = useSearchParams().get("kind");
  useEffect(() => {
    if (kind !== "template") router.replace(`${pathname}?kind=template`, { scroll: false });
  }, [kind, pathname, router]);
  return null;
}
