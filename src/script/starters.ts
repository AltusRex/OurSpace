/**
 * Starter scripts for the editor's Script tab. Each one brings the boxes it needs (added only
 * if a box with that name isn't there yet) and a short, commented script to remix.
 */
import type { ContainerInstance } from "../model.js";

export interface ScriptStarter {
  label: string;
  description: string;
  boxes: ContainerInstance[];
  script: string;
}

const plain = { background: "transparent", "border-color": "transparent" };

export const SCRIPT_STARTERS: Record<string, ScriptStarter> = {
  "catch-the-star": {
    label: "Catch the Star (game)",
    description: "Visitors press Play, then click a jumping star as many times as they can in 20 seconds. Scores go to a High scores box.",
    boxes: [
      {
        // One box holds the whole game, so it works in any layout: the star only ever jumps
        // around inside it.
        id: "game",
        type: "group",
        title: "Catch the Star!",
        props: { direction: "column", gap: 0 },
        style: { "min-height": "300px" },
        placement: { x: 24, y: 24, w: 420, h: 320, z: 1 },
        children: [
          {
            id: "score-label",
            type: "box",
            props: { html: "<p>Press Play, then click the star as many times as you can in 20 seconds!</p>" },
            style: { ...plain, "font-weight": "bold", "text-align": "center" },
          },
          {
            id: "star",
            type: "box",
            // Bare text, not a paragraph: paragraph margins would push the star out of its box.
            props: { html: "★" },
            style: {
              ...plain,
              "box-shadow": "none",
              width: "48px",
              height: "48px",
              padding: "0",
              margin: "8px auto 0",
              "font-size": "40px",
              "line-height": "48px",
              "text-align": "center",
              color: "#f60",
              cursor: "pointer",
              "user-select": "none",
            },
          },
        ],
      },
      { id: "scores", type: "high-scores", props: { count: 10 }, placement: { x: 468, y: 24, w: 300, h: 320, z: 1 } },
    ],
    script: `--@interactable game
-- Catch the Star: click the star as many times as you can in 20 seconds.
-- "--@interactable game" puts a Play button on the game box, so the game
-- only starts when a visitor wants to play.

local star, label = box("star"), box("score-label")
local score, playing = 0, false

-- Jump to a random spot inside the game box.
local function jump()
  local gx, gy, gw, gh = box("game"):bounds()
  star:move_to(gx + random(8, gw - 56), gy + random(70, gh - 56), { time = 0.15, ease = "bounce" })
end

star:on("click", function()
  if not playing then
    playing, score = true, 0
    after(20, function()
      playing = false
      label:set_text("Time! You caught the star " .. score .. " times. Click it to play again.")
      scores.submit(score)   -- goes to the High scores box
    end)
  end
  score = score + 1
  label:set_text("Score: " .. score)
  jump()
end)

every(1.2, function() if playing then jump() end end)
label:set_text("Click the star to start! You have 20 seconds.")
`,
  },

  slideshow: {
    label: "Slideshow",
    description: "Fades between the pictures in a box every 3 seconds.",
    boxes: [
      {
        id: "slides",
        type: "box",
        title: "My pictures",
        props: { html: '<p><img src="media:stars" alt="Starry night"><img src="media:glitter" alt="Pink glitter"><img src="media:glitter-blue" alt="Blue glitter"></p>' },
        placement: { x: 24, y: 400, w: 320, h: 260, z: 1 },
      },
    ],
    script: `-- Slideshow: shows the pictures in the "slides" box one at a time.
-- Add more pictures to the box and change count to match.

local slides, n, count = box("slides"), 1, 3
slides:set_image(1)

every(3, function()
  n = n % count + 1
  slides:fade(0, 0.4)
  after(0.4, function()
    slides:set_image(n)
    slides:fade(1, 0.4)
  end)
end)
`,
  },

  sparkles: {
    label: "Sparkle cursor",
    description: "Three sparkles follow the mouse around the profile.",
    boxes: [1, 2, 3].map((i) => ({
      id: `spark${i}`,
      type: "box",
      props: { html: `<p>${["✦", "✧", "✶"][i - 1]}</p>` },
      style: { ...plain, "font-size": `${26 - i * 4}px`, color: ["#ff3399", "#ffcc00", "#33ccff"][i - 1] },
      placement: { x: 800 + i * 30, y: 24, w: 32, h: 32, z: 50 },
    })),
    script: `-- Sparkle cursor: three sparkles follow your mouse around the profile.

local sparks = { box("spark1"), box("spark2"), box("spark3") }

every(0.05, function()
  local x, y = mouse()
  for i, s in ipairs(sparks) do
    s:move_to(x + 6 + i * 8, y + 6 + i * 6, { time = 0.1 * i, ease = "ease-out" })
  end
end)
`,
  },

  snow: {
    label: "Falling snow",
    description: "Snowflakes drift down the profile and start again at the top.",
    boxes: [1, 2, 3, 4, 5].map((i) => ({
      id: `flake${i}`,
      type: "box",
      props: { html: "<p>❄</p>" },
      style: { ...plain, "font-size": `${14 + (i % 3) * 6}px`, color: "#ffffff", "text-shadow": "0 0 3px #6699cc" },
      placement: { x: 60 + i * 140, y: 0, w: 32, h: 32, z: 40 },
    })),
    script: `-- Falling snow: each flake drifts to the bottom, then starts again at the top.

local width, height = page_size()   -- the size of your whole profile

local function fall(flake)
  flake:move_to(random(0, width - 40), -40)
  after(0.1, function()
    flake:move_to(random(0, width - 40), height - 40, { time = random(8, 14), ease = "linear" })
  end)
end

for i = 1, 5 do
  local flake = box("flake" .. i)
  after(i * 1.5, function()
    fall(flake)
    every(15, function() fall(flake) end)
  end)
end
`,
  },

  fortune: {
    label: "Fortune teller",
    description: "Click the box for a fortune.",
    boxes: [
      {
        id: "fortune",
        type: "box",
        title: "Fortune Teller",
        props: { html: "<p>Click me for your fortune!</p>" },
        style: { "text-align": "center", "font-size": "14px" },
        placement: { x: 368, y: 400, w: 300, h: 120, z: 1 },
      },
    ],
    script: `-- Fortune teller: click the box for a fortune.

local fortunes = {
  "A new friend is closer than you think.",
  "Your Top 8 is about to change.",
  "Today is a good day to redo your layout.",
  "Someone is reading your blurbs right now.",
  "Expect glitter.",
}
local turn = 0

box("fortune"):on("click", function(b)
  turn = turn + 360
  b:spin(turn, 0.6)
  b:set_text(fortunes[random(#fortunes)])
end)
`,
  },
};
