import { Children, Fragment, isValidElement, type ReactNode } from 'react';

/** A component's children as one flat list, with every Fragment opened, so rows or cells a caller grouped in `<>` count one by one. */
export function flatChildren(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap(child => isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment ? flatChildren(child.props.children) : [child]);
}
