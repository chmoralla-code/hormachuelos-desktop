// The looks the picker a video request's Send opens offers. The prompt itself is
// written in video-choices.ts (no picture imports there, so it can be tested
// on its own); its parts are re-exported here for the chat.

import type { VideoLook } from "./video-choices";
export {
  asksForVideo,
  DETAILS_HEADING,
  improveVideoPrompt,
  isImproved,
  isReadFirst,
  readFirstPrompt,
  videoDefaults,
  withoutReadFirst
} from "./video-choices";
export type { TemplateVersion, VideoChoices, VideoLook } from "./video-choices";

import glowLaunch from "../assets/video-looks/glow-launch.jpg";
import boldEditorial from "../assets/video-looks/bold-editorial.jpg";
import darkShowcase from "../assets/video-looks/dark-showcase.jpg";
import graphicPoster from "../assets/video-looks/graphic-poster.jpg";
import soft3d from "../assets/video-looks/soft-3d.jpg";
import redGlow from "../assets/video-looks/red-glow.jpg";
import darkToLight from "../assets/video-looks/dark-to-light.jpg";
import kineticFilm from "../assets/video-looks/kinetic-film.jpg";
import chromeFuture from "../assets/video-looks/chrome-future.jpg";
import morphUi from "../assets/video-looks/morph-ui.jpg";
import engravedTessellation from "../assets/video-looks/engraved-tessellation.jpg";
import wordPalette from "../assets/video-looks/word-palette.jpg";
import typeRingPoster from "../assets/video-looks/type-ring-poster.jpg";
import silhouetteCalm from "../assets/video-looks/silhouette-calm.jpg";
import animatorNotes from "../assets/video-looks/animator-notes.jpg";
import beatCutReel from "../assets/video-looks/beat-cut-reel.jpg";
import halftonePitch from "../assets/video-looks/halftone-pitch.jpg";
import paperStory from "../assets/video-looks/paper-story.jpg";
import cursorTeam from "../assets/video-looks/cursor-team.jpg";
import orbitSwarm from "../assets/video-looks/orbit-swarm.jpg";
import retroDesktop from "../assets/video-looks/retro-desktop.jpg";
import highlighterType from "../assets/video-looks/highlighter-type.jpg";
import emberCards from "../assets/video-looks/ember-cards.jpg";
import sketchExplainer from "../assets/video-looks/sketch-explainer.jpg";
import galleryMorph from "../assets/video-looks/gallery-morph.jpg";
import studioPreviewReel from "../assets/video-looks/studio-preview-reel.jpg";

export const VIDEO_LOOKS: VideoLook[] = [
  // Without this card the kinetic film was reached only by typing its trigger
  // words ("kinetic film", "whip pans") and picking no look.
  { id: "kinetic-film", name: "Kinetic film", blurb: "Never still: whip pans, colour flips, zooms through letters, motion blur", thumb: kineticFilm, template: "film" },
  { id: "glow-launch", name: "Glow launch", blurb: "Dark, cinematic: big words, glowing light, screens flying past", thumb: glowLaunch },
  { id: "bold-editorial", name: "Bold editorial", blurb: "Paper and mint, heavy type, a problem then the answer", thumb: boldEditorial },
  { id: "dark-showcase", name: "3D showcase", blurb: "Light streaks, phones and screens turning in 3D", thumb: darkShowcase },
  { id: "graphic-poster", name: "Graphic poster", blurb: "Swiss poster: red, blue and cream, shapes and grids", thumb: graphicPoster },
  { id: "soft-3d", name: "Soft 3D", blurb: "Soft grey and orange, 3D type, springy UI pieces", thumb: soft3d },
  { id: "red-glow", name: "Red glow launcher", blurb: "Black and red glow, glassy app windows tilting in 3D, a search bar and flash words", thumb: redGlow },
  { id: "dark-to-light", name: "Dark to light", blurb: "A dark wall of floating windows that turns into bright, soft lavender cards", thumb: darkToLight, template: "darklight" },
  // The shelf. Each one is a different finished design, so a user picks by the
  // movement they want instead of describing it. See the note above.
  { id: "chrome-future", name: "Chrome future", blurb: "Electric blue: 3D cubes, a word tunnel, liquid chrome type, a terminal readout", thumb: chromeFuture },
  { id: "type-ring-poster", name: "Type ring poster", blurb: "A still poster that never stops: type ring, wireframe globe, thin rotating orbits", thumb: typeRingPoster },
  { id: "word-palette", name: "Word palette", blurb: "Colour named out loud: bold stripes flip as each word lands, tomato to stormcloud", thumb: wordPalette },
  { id: "morph-ui", name: "Morph UI", blurb: "One shape becomes a button, a loader, a player and a slider - pure UI motion", thumb: morphUi },
  { id: "engraved-tessellation", name: "Engraved tessellation", blurb: "Black and cream, engraved birds and fish weaving through a tessellated pattern", thumb: engravedTessellation },
  { id: "silhouette-calm", name: "Silhouette calm", blurb: "Slow and quiet: a silhouette, a glowing portal, light opening into a doorway", thumb: silhouetteCalm },
  { id: "animator-notes", name: "Animator notes", blurb: "Animation principles live: a bouncing ball, staggered type, easing curves, hand-written notes", thumb: animatorNotes },
  { id: "beat-cut-reel", name: "Beat cut reel", blurb: "Acid green on charcoal: streaking wide type, easing races, shape morphs, truchet waves", thumb: beatCutReel },
  { id: "halftone-pitch", name: "Halftone pitch", blurb: "Dithered halftone mascot, pop-up product cards, a phone store, a checkout bento", thumb: halftonePitch },
  { id: "paper-story", name: "Paper story", blurb: "Torn-paper collage: a note folds into a plane, flies to a friend, returns as a book", thumb: paperStory },
  { id: "cursor-team", name: "Cursor team", blurb: "Typed title zoom, a prompt box, colour cursor pills swarming a live preview, a palette wipe", thumb: cursorTeam },
  { id: "orbit-swarm", name: "Orbit swarm", blurb: "Turning ring index, tangled line fans, rows of marching agents, a dense mono HUD", thumb: orbitSwarm },
  { id: "retro-desktop", name: "Retro desktop", blurb: "Retro OS boot, pixel desktop, crash screen, setup wizard, cascading dialogs, a dancing mascot", thumb: retroDesktop },
  { id: "highlighter-type", name: "Highlighter type", blurb: "Dot-screen mascot, copy that types in word by word under a highlighter, hard-shadow UI cards", thumb: highlighterType },
  { id: "ember-cards", name: "Ember cards", blurb: "Dark ember smoke: post cards flip in 3D, a calendar tilts into bars, numbers roll up", thumb: emberCards },
  { id: "sketch-explainer", name: "Sketch explainer", blurb: "Light, clean UI: a handwritten hook, a step bar, sliding cards, sketches that draw in", thumb: sketchExplainer },
  { id: "gallery-morph", name: "Gallery morph", blurb: "A scrolling tile wall opens one card that morphs: button, loader, player, photo iris", thumb: galleryMorph },
  { id: "studio-preview-reel", name: "Studio reel", blurb: "Warm studio frame: dot-matrix file, upload bar, layered stream, dotted globe, logo landing", thumb: studioPreviewReel },
];
