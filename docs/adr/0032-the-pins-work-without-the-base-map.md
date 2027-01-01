# The pins work without the base map

The map opens with an empty style, puts the pins on it, and only then loads the base map underneath. Pins come from the trip in the browser, so they need nothing else. If the style or some tiles cannot be loaded, the pins stay, people can still place and move them, and the board says what is missing. It tries again when the browser is back online, or when asked. Every stop is also listed by name next to the map, for browsers that cannot draw one and for screen readers.

The service worker keeps MapLibre, about 1.6 MB, because without it there would be no pins offline. It is a part of the app that is loaded only when someone opens the map. The service worker does not keep map tiles: offline base maps are not a goal, and nobody could say which tiles a trip will need.

The base map is the Liberty style of OpenFreeMap, which needs no key. Its tile description contains the attribution that it requires, and MapLibre shows that on the map. A build can use another style, which then brings its own tiles and attribution.

## Consequences

The browser asks OpenFreeMap directly for the area that someone looks at. The map opens around the pins, so OpenFreeMap learns roughly where the trip goes, and the address of the person. It does not learn which trip it is, or the names and exact locations of its stops. Nothing is asked before someone opens the map.

A pin is placed by clicking, or by moving the map under a pin in its middle. The second way needs no pointer, so nothing on the map has to be dragged.

A dropped pin becomes a stop only once it has a name. The name and the location are saved together, so nobody else sees an unnamed stop.
