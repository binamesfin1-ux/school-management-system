/**
 * Turns a flat list of `{ to, label, icon }` links (the shape the "Director
 * access" panel consumes) into the grouped navigation the shared shell renders.
 *
 * Every link must land in a section; anything the section map forgets is put in
 * a trailing "More" group so a link can never silently disappear from the menu.
 */
export function buildGroups(links, sections, base) {
  const used = new Set();
  const groups = Object.entries(sections)
    .map(([label, segments]) => ({
      label,
      items: segments
        .map((segment) => {
          const link = links.find((l) => l.to === segment);
          if (!link) return null;
          used.add(link.to);
          return { ...link, to: `${base}/${link.to}` };
        })
        .filter(Boolean)
    }))
    .filter((group) => group.items.length > 0);

  const leftover = links.filter((l) => !used.has(l.to));
  if (leftover.length) {
    groups.push({
      label: 'More',
      items: leftover.map((l) => ({ ...l, to: `${base}/${l.to}` }))
    });
  }
  return groups;
}
