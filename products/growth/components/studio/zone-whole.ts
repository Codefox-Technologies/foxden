/** The zone's words never break apart ("New / York"). */
export const zoneWhole = (when: string): string => when.replace(/, ([^,]+ time)$/, (_, zone: string) => `, ${zone.replace(/ /g, " ")}`);
