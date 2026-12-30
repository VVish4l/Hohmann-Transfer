# To The Moon

A browser-based Hohmann-style Moon launch-window planner built from my CS50P project.

## Features

- Click a world map to choose a launch site.
- Enter latitude/longitude manually.
- Use launch-site presets.
- Search a 30-day window using real lunar ephemeris data.
- Rank candidate launch times by Earth-Moon transfer geometry.
- Report approximate delta-v, transfer time, inclination, and fuel.
- Show a daily launch-window chart.
- Animate an Earth-to-Moon transfer visualization.

## Model scope

This is an idealized two-body planning model. It does not model atmospheric drag, gravity losses during ascent, a full powered launch, Earth-Moon three-body dynamics, or a detailed lunar landing/capture sequence. The Moon position comes from Astronomy Engine in the browser.

## GitHub Pages

The static site is served from `docs/` on the `main` branch.
