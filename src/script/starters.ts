/**
 * Starter scripts for the editor's Script tab. Each one brings the boxes it needs (added only
 * if a box with that name isn't there yet) and a short, commented script to remix. The script
 * is attached to one of those boxes (`scriptBox`), where it sees that box as `self`, so several
 * starters can live on one profile side by side.
 */
import type { ContainerInstance } from "../model.js";

export interface ScriptStarter {
  label: string;
  description: string;
  boxes: ContainerInstance[];
  /** The box the script is attached to, or "" for a whole-profile script. */
  scriptBox: string;
  script: string;
}

const plain = { background: "transparent", "border-color": "transparent" };

/** The boxes of the Catch the Star game (without its scoreboard). */
function starGame(): ContainerInstance[] {
  return [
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
  ];
}

/** The Catch the Star script. `header` goes after --@interactable; `submit` replaces the score line. */
function starScript(header: string, submit: string): string {
  return `--@interactable
${header}-- Catch the Star: click the star as many times as you can in 20 seconds.
-- This script lives on the game box, so "self" is the game box.
-- "--@interactable" covers it with a Play button: the game only starts
-- when a visitor wants to play.

local star, label = box("star"), box("score-label")
local score, playing = 0, false

-- Jump to a random spot inside the game box.
local function jump()
  local gx, gy, gw, gh = self:bounds()
  star:move_to(gx + random(8, gw - 56), gy + random(70, gh - 56), { time = 0.15, ease = "bounce" })
end

star:on("click", function()
  if not playing then
    playing, score = true, 0
    after(20, function()
      playing = false
      label:set_text("Time! You caught the star " .. score .. " times. Click it to play again.")
      ${submit}
      sound.play("win")
    end)
  end
  score = score + 1
  sound.play("coin")     -- sounds play once the visitor has clicked in the profile
  label:set_text("Score: " .. score)
  jump()
end)

every(1.2, function() if playing then jump() end end)
label:set_text("Click the star to start! You have 20 seconds.")
`;
}

export const SCRIPT_STARTERS: Record<string, ScriptStarter> = {
  "catch-the-star": {
    label: "Catch the Star (game)",
    description: "Visitors press Play, then click a jumping star as many times as they can in 20 seconds. Scores go to a High scores box.",
    boxes: [...starGame(), { id: "scores", type: "high-scores", props: { count: 10 }, placement: { x: 468, y: 24, w: 300, h: 320, z: 1 } }],
    scriptBox: "game",
    script: starScript("", "scores.submit(score)   -- goes to the High scores box"),
  },

  "star-board-host": {
    label: "Catch the Star, shared with friends (host)",
    description: "The star game with a scoreboard your friends' profiles can share. Friends add the \"join\" starter with your username.",
    boxes: [...starGame(), { id: "star-board", type: "high-scores", title: "Friends' Star Board", props: { count: 10, space: "starboard" }, placement: { x: 468, y: 24, w: 300, h: 320, z: 1 } }],
    scriptBox: "game",
    script: starScript(
      `--@space starboard board
-- "--@space" opens a board named "starboard" that friends' profiles can join.
-- Friends pick the "join" starter and put your username in it.
local board = space()
`,
      "board:submit(score)   -- goes to the shared board",
    ),
  },

  "star-board-member": {
    label: "Catch the Star, shared with friends (join a friend's board)",
    description: "The star game, posting to a friend's shared board. Change \"yourfriend\" (twice) to the username of the friend who hosts it.",
    boxes: [...starGame(), { id: "star-board", type: "high-scores", title: "Friends' Star Board", props: { count: 10, space: "yourfriend/starboard" }, placement: { x: 468, y: 24, w: 300, h: 320, z: 1 } }],
    scriptBox: "game",
    script: starScript(
      `--@join yourfriend/starboard
-- Change "yourfriend" above to the username of the friend who hosts the board,
-- and in the High scores box's "Shared board" setting too. You need to be friends.
local board = space()
`,
      "board:submit(score)   -- goes to your friend's shared board",
    ),
  },

  "hug-counter": {
    label: "Hug counter, shared with friends",
    description: "A button that sends a hug. One count is shared by your page and every friend's page that joins it with --@join yourname/hugs.",
    boxes: [
      {
        id: "hugs",
        type: "group",
        title: "Hugs",
        props: { direction: "column", gap: 8 },
        placement: { x: 24, y: 680, w: 300, h: 160, z: 1 },
        children: [
          { id: "hug-count", type: "box", props: { html: "<p>Hugs: loading…</p>" }, style: { ...plain, "font-size": "20px", "text-align": "center", "font-weight": "bold" } },
          { id: "hug-button", type: "box", props: { html: "<p>🤗 Send a hug</p>" }, style: { "text-align": "center", cursor: "pointer", "border-radius": "8px" } },
        ],
      },
    ],
    scriptBox: "hugs",
    script: `--@space hugs counter
-- One shared number. Friends join it from their own pages with a script
-- that starts with: --@join yourname/hugs  (put your username in).
-- Visitors don't have to Join to add a hug: a counter keeps no names.

local hugs = space()
local count = box("hug-count")

local function show(n) count:set_text("Hugs: " .. n) end
hugs:on_change(show)
show(hugs:value())

box("hug-button"):on("click", function(b)
  hugs:add(1)
  b:scale(1.15, 0.1)
  after(0.15, function() b:scale(1, 0.1) end)
end)
`,
  },

  "mood-poll": {
    label: "Mood poll, shared with friends",
    description: "Visitors pick their mood; the tally is shared by every friend's page that joins it with --@join yourname/moods. Each visitor has one vote and can change it.",
    boxes: [
      {
        id: "moods",
        type: "group",
        title: "How's everyone feeling?",
        props: { direction: "column", gap: 6 },
        placement: { x: 348, y: 680, w: 320, h: 260, z: 1 },
        children: [
          { id: "mood-happy", type: "box", props: { html: "<p>😄 Happy</p>" }, style: { cursor: "pointer" } },
          { id: "mood-sleepy", type: "box", props: { html: "<p>😴 Sleepy</p>" }, style: { cursor: "pointer" } },
          { id: "mood-hyper", type: "box", props: { html: "<p>⚡ Hyper</p>" }, style: { cursor: "pointer" } },
          { id: "mood-emo", type: "box", props: { html: "<p>🖤 Emo</p>" }, style: { cursor: "pointer" } },
        ],
      },
    ],
    scriptBox: "moods",
    script: `--@space moods store
-- A shared store: each visitor keeps their own "mood" entry, and everyone
-- sees the tally. Friends join it with: --@join yourname/moods
-- The first vote asks the visitor to Join; votes never show names.

local moods = space()
local choices = {
  { box = "mood-happy", key = "happy", label = "😄 Happy" },
  { box = "mood-sleepy", key = "sleepy", label = "😴 Sleepy" },
  { box = "mood-hyper", key = "hyper", label = "⚡ Hyper" },
  { box = "mood-emo", key = "emo", label = "🖤 Emo" },
}

local function tally()
  local counts = {}
  for _, e in ipairs(moods:entries()) do
    if e.key == "mood" then counts[e.value] = (counts[e.value] or 0) + 1 end
  end
  local mine = moods:mine("mood")
  for _, c in ipairs(choices) do
    local mark = (mine == c.key) and "  ← you" or ""
    box(c.box):set_text(c.label .. ": " .. (counts[c.key] or 0) .. mark)
  end
end

for _, c in ipairs(choices) do
  box(c.box):on("click", function() moods:set("mood", c.key) end)
end
moods:on_change(tally)
tally()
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
    scriptBox: "slides",
    script: `-- Slideshow: shows this box's pictures one at a time.
-- Add more pictures to the box and change count to match.

local n, count = 1, 3
self:set_image(1)

every(3, function()
  n = n % count + 1
  self:fade(0, 0.4)
  after(0.4, function()
    self:set_image(n)
    self:fade(1, 0.4)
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
    scriptBox: "spark1",
    script: `-- Sparkle cursor: three sparkles follow your mouse around the profile.
-- This script lives on the first sparkle and moves all three.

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
    scriptBox: "flake1",
    script: `-- Falling snow: each flake drifts to the bottom, then starts again at the top.
-- This script lives on the first snowflake and moves all five.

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
    scriptBox: "fortune",
    script: `-- Fortune teller: click this box for a fortune.

local fortunes = {
  "A new friend is closer than you think.",
  "Your Top 8 is about to change.",
  "Today is a good day to redo your layout.",
  "Someone is reading your blurbs right now.",
  "Expect glitter.",
}
local turn = 0

self:on("click", function(b)
  turn = turn + 360
  b:spin(turn, 0.6)
  b:set_text(fortunes[random(#fortunes)])
end)
`,
  },

  // Whole-profile scripts: they work on whatever boxes the profile has, through all_boxes().

  "hover-wiggle": {
    label: "Whole profile: boxes wiggle on hover",
    description: "Every box on the profile tilts a little when the mouse moves over it.",
    boxes: [],
    scriptBox: "",
    script: `-- Hover wiggle: every box tilts a little when the mouse is over it.
-- This is a whole-profile script: all_boxes() is every box on the profile.

for _, b in ipairs(all_boxes()) do
  b:on("hover", function() b:spin(random(-3, 3), 0.15) end)
  b:on("leave", function() b:spin(0, 0.3) end)
end
`,
  },

  "slide-in": {
    label: "Whole profile: boxes slide in",
    description: "When the profile opens, the boxes slide up into place one after another.",
    boxes: [],
    scriptBox: "",
    script: `-- Slide in: boxes start a little lower and invisible, then slide up into
-- place one after another, top to bottom.

for i, b in ipairs(all_boxes()) do
  b:fade(0, 0)
  b:move_by(0, 30)
  after(0.1 + i * 0.12, function()
    b:fade(1, 0.5)
    b:move_by(0, -30, { time = 0.5, ease = "ease-out" })
  end)
end
`,
  },

  "secret-word": {
    label: "Whole profile: secret word",
    description: "Typing the secret word anywhere on the profile makes every box do a spin.",
    boxes: [],
    scriptBox: "",
    script: `-- Secret word: type it anywhere on the profile and every box spins.
-- Change the word to your own (letters and numbers only).
local secret = "rawr"
local typed = ""

on_key(function(key)
  typed = (typed .. key:lower()):sub(-#secret)
  if typed == secret then
    typed = ""
    for i, b in ipairs(all_boxes()) do
      after(i * 0.05, function()
        b:spin(360, 0.8)
        after(0.8, function() b:spin(0, 0) end)
      end)
    end
  end
end)
`,
  },
};
