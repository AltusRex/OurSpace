import { describe, expect, it } from "vitest";
import { cropRect, pan, settle, startCrop, zoomTo } from "../server/site/photos-client/crop.js";

describe("profile picture crop math", () => {
  it("starts with the largest centred square", () => {
    expect(cropRect(startCrop(400, 200))).toEqual({ sx: 100, sy: 0, size: 200 });
    expect(cropRect(startCrop(300, 600))).toEqual({ sx: 0, sy: 150, size: 300 });
  });

  it("zooms around the centre and keeps the zoom between 1 and 4", () => {
    const s = zoomTo(startCrop(400, 400), 2);
    expect(cropRect(s)).toEqual({ sx: 100, sy: 100, size: 200 });
    expect(zoomTo(s, 99).zoom).toBe(4);
    expect(zoomTo(s, 0).zoom).toBe(1);
    expect(settle({ w: 100, h: 100, zoom: NaN, cx: NaN, cy: NaN })).toEqual({ w: 100, h: 100, zoom: 1, cx: 50, cy: 50 });
  });

  it("pans opposite the drag, scaled to the view, and never leaves the picture", () => {
    const s = zoomTo(startCrop(400, 400), 2); // a 200px square on a 200px-wide view: 1:1
    expect(cropRect(pan(s, 50, 0, 200))).toEqual({ sx: 50, sy: 100, size: 200 });
    const far = pan(s, -5000, -5000, 200);
    expect(cropRect(far)).toEqual({ sx: 200, sy: 200, size: 200 });
    // Zooming out after panning to a corner pulls the square back inside.
    expect(cropRect(zoomTo(far, 1))).toEqual({ sx: 0, sy: 0, size: 400 });
  });
});
