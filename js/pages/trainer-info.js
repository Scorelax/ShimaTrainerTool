// Trainer Info Page - Detailed Trainer Information Display

import { esc } from '../utils/html.js';
import { TrainerAPI } from '../api.js';
import { allCachedPokemon, heldByText, allHeldMessage, bagHolders, currentHP as currentHPOf, currentVP as currentVPOf, pokemonKey } from '../utils/owned-pokemon.js';
import { showError, showSuccess } from '../utils/notifications.js';
import { audioManager } from '../utils/audio.js';
import { showCombatAlert, showCombatConfirm } from '../utils/combat-alert.js';
import { addItem, currentHP, currentVP, featEntries, listText, loadTrainer, storeTrainer } from '../utils/trainer-data.js';
import { hasName } from '../utils/battle-lists.js';
import { getMaxCharges, trainerBefore, recalcTrainer, specializationOptions, applySpecializationOption } from '../utils/trainer-levels.js';
import { itemHeadHtml, itemPictureHtml, showItemHead } from '../utils/item-info.js';

// Module-level variable to track selected inventory item
let selectedItemData = null;

// Handler reference for the live trainer-data push listener -- window-level
// listeners survive the router's innerHTML swap between pages, so this must
// be removed before being re-added on every visit or it stacks duplicates.
let trainerUpdateHandler = null;

export function renderTrainerInfo() {
  // Load trainer data from session storage
  const trainerDataStr = sessionStorage.getItem('trainerData');
  if (!trainerDataStr) {
    return '<div class="error">No trainer data found. Please return to the home page.</div>';
  }

  const trainerData = loadTrainer();

  // Extract trainer info
  const trainerImage = trainerData.image || 'assets/Pokeball.png';
  const trainerName = trainerData.name || 'Unknown Trainer';
  const trainerLevel = trainerData.level || 1;
  const trainerHD = trainerData.combat.hitDie || 0;
  const trainerVD = trainerData.combat.vitalityDie || 0;
  const trainerSTR = trainerData.stats.strength || 10;
  const trainerDEX = trainerData.stats.dexterity || 10;
  const trainerCON = trainerData.stats.constitution || 10;
  const trainerINT = trainerData.stats.intelligence || 10;
  const trainerWIS = trainerData.stats.wisdom || 10;
  const trainerCHA = trainerData.stats.charisma || 10;
  const trainerHP = trainerData.combat.maxHP || 0;
  const trainerVP = trainerData.combat.maxVP || 0;
  const trainerAC = trainerData.combat.ac || 10;
  const trainerSpeed = trainerData.combat.walkingSpeed || 30;
  const SAVE_ABBREV = { strength:'STR', dexterity:'DEX', constitution:'CON', intelligence:'INT', wisdom:'WIS', charisma:'CHA' };
  const trainerSavingThrows = listText(trainerData.savingThrows).split(',').map(s => { const k = s.trim().toLowerCase(); return SAVE_ABBREV[k] || s.trim(); }).join(', ');
  const trainerInitiative = trainerData.combat.initiative || 0;
  const trainerProficiency = trainerData.combat.proficiency || 2;
  const trainerSkills = trainerData.skills.join(', ');
  const trainerMoney = trainerData.money || 0;
  const trainerLeaguePoints = trainerData.leaguePoints || 0;
  const strModifier = trainerData.modifiers.strength || 0;
  const dexModifier = trainerData.modifiers.dexterity || 0;
  const conModifier = trainerData.modifiers.constitution || 0;
  const intModifier = trainerData.modifiers.intelligence || 0;
  const wisModifier = trainerData.modifiers.wisdom || 0;
  const chaModifier = trainerData.modifiers.charisma || 0;
  // Explicit null/undefined/'' checks -- a trainer legitimately at 0 HP/VP/AC
  // must not fall back to the max value the way `||` would treat it.
  const currentHP = (trainerData.current.hp !== null && trainerData.current.hp !== undefined && trainerData.current.hp !== '') ? trainerData.current.hp : trainerHP;
  const currentVP = (trainerData.current.vp !== null && trainerData.current.vp !== undefined && trainerData.current.vp !== '') ? trainerData.current.vp : trainerVP;
  const currentAC = (trainerData.current.ac !== null && trainerData.current.ac !== undefined && trainerData.current.ac !== '') ? trainerData.current.ac : trainerAC;
  const trainerPath = trainerData.trainerPath || 'None';

  // Parse skills (comma-separated string)
  const skillsArray = trainerSkills ? trainerSkills.split(',').map(s => s.trim()).filter(s => s) : [];

  // All skills list with associated stat modifier
  const _strMod = parseInt(strModifier) || 0;
  const _dexMod = parseInt(dexModifier) || 0;
  const _intMod = parseInt(intModifier) || 0;
  const _wisMod = parseInt(wisModifier) || 0;
  const _chaMod = parseInt(chaModifier) || 0;
  const allSkills = [
    { name: "Athletics",       stat: "STR", mod: _strMod },
    { name: "Acrobatics",      stat: "DEX", mod: _dexMod },
    { name: "Sleight of Hand", stat: "DEX", mod: _dexMod },
    { name: "Stealth",         stat: "DEX", mod: _dexMod },
    { name: "Arcana",          stat: "INT", mod: _intMod },
    { name: "History",         stat: "INT", mod: _intMod },
    { name: "Investigation",   stat: "INT", mod: _intMod },
    { name: "Nature",          stat: "INT", mod: _intMod },
    { name: "Religion",        stat: "INT", mod: _intMod },
    { name: "Animal Handling", stat: "WIS", mod: _wisMod },
    { name: "Insight",         stat: "WIS", mod: _wisMod },
    { name: "Medicine",        stat: "WIS", mod: _wisMod },
    { name: "Perception",      stat: "WIS", mod: _wisMod },
    { name: "Survival",        stat: "WIS", mod: _wisMod },
    { name: "Deception",       stat: "CHA", mod: _chaMod },
    { name: "Intimidation",    stat: "CHA", mod: _chaMod },
    { name: "Performance",     stat: "CHA", mod: _chaMod },
    { name: "Persuasion",      stat: "CHA", mod: _chaMod }
  ];

  // Parse badge effects for skill bonuses
  // Regex matches: "+N to <skill> skill check(s)" or "+N to all skill checks"
  const badgeSkillBonuses = {};
  const allItems = JSON.parse(sessionStorage.getItem('items') || '[]');
  const inventoryNames = trainerData.inventory.map(i => i.name);
  const earnedBadges = allItems.filter(item =>
    item.category === 'Badges, Seals & Sigils' && inventoryNames.includes(item.name)
  );
  const skillBonusRegex = /\+(\d+)\s+to\s+([\w\s]+?)\s+skill\s+checks?/gi;
  earnedBadges.forEach(badge => {
    const effectText = badge.effect || badge.description || '';
    let match;
    skillBonusRegex.lastIndex = 0;
    while ((match = skillBonusRegex.exec(effectText)) !== null) {
      const amount = parseInt(match[1]);
      const targets = match[2].trim().toLowerCase();
      // Support "all" or "skill1 and skill2" style
      targets.split(/\s+and\s+/).forEach(t => {
        const key = t.trim();
        if (key) badgeSkillBonuses[key] = (badgeSkillBonuses[key] || 0) + amount;
      });
    }
  });

  const html = `
    <div class="trainer-info-page">
      <style>
        body, .content {
          background:
            radial-gradient(circle at 20% 80%, rgba(255, 222, 0, 0.15) 0%, transparent 50%),
            radial-gradient(circle at 80% 20%, rgba(59, 76, 202, 0.15) 0%, transparent 50%),
            radial-gradient(circle at 40% 40%, rgba(238, 21, 21, 0.3) 0%, transparent 40%),
            linear-gradient(to bottom, #c41111 0%, #970909 50%, #6e0404 100%);
          min-height: 100vh;
          position: relative;
        }

        body::before, .content::before {
          content: '';
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-image:
            radial-gradient(circle, rgba(255, 255, 255, 0.03) 1px, transparent 1px),
            radial-gradient(circle, rgba(255, 255, 255, 0.03) 1px, transparent 1px);
          background-size: 50px 50px, 80px 80px;
          background-position: 0 0, 40px 40px;
          pointer-events: none;
          z-index: 0;
        }

        .trainer-info-page {
          display: grid;
          grid-template-columns: minmax(25%, 30%) 1fr;
          gap: clamp(1.5rem, 3vw, 3rem);
          padding: clamp(0.75rem, 1.5vh, 1.5rem) clamp(0.5rem, 1vw, 2rem) clamp(0.75rem, 1.5vh, 1rem);
          min-height: auto;
          position: relative;
          z-index: 1;
        }

        .trainer-info-page h1 {
          position: absolute;
          top: clamp(15px, 3vh, 20px);
          left: 50%;
          transform: translateX(-50%);
          color: white;
          margin: 0;
          font-size: clamp(2rem, 5vw, 3rem);
          text-transform: uppercase;
          letter-spacing: clamp(1px, 0.5vw, 3px);
          text-shadow: 0 clamp(3px, 0.8vh, 4px) clamp(8px, 2vh, 10px) rgba(0,0,0,0.8);
          font-weight: 900;
          z-index: 1000;
          /* kept clear of the Pokédex at the top right (and the back button, the same either side): a long
             name goes onto two lines, between its words, and is made smaller until it fits (fitTrainerName) */
          width: max-content;
          max-width: calc(100% - 2 * (clamp(54px, 11vw, 66px) + 0.6rem));
          text-align: center;
          line-height: 1.05;
        }

        .left-column {
          display: flex;
          flex-direction: column;
          gap: clamp(1rem, 2vh, 1.5rem);
          padding-top: clamp(4rem, 8vh, 5rem);
        }

        .trainer-image-container {
          width: 100%;
          aspect-ratio: 1;
          cursor: pointer;
          position: relative;
          border-radius: clamp(15px, 3vw, 20px);
          overflow: hidden;
          border: 2px solid var(--border-accent);
          box-shadow: 0 clamp(8px, 2vh, 10px) clamp(25px, 5vw, 30px) rgba(0,0,0,0.5),
                      0 0 clamp(20px, 4vw, 30px) rgba(255,222,0,0.3);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }

        .trainer-image-container:hover {
          transform: translateY(-3px);
          box-shadow: 0 clamp(12px, 3vh, 15px) clamp(30px, 6vw, 35px) rgba(0,0,0,0.6),
                      0 0 clamp(25px, 5vw, 35px) rgba(255,222,0,0.5);
          border-color: #FFC700;
        }

        .trainer-image-container::after {
          content: 'EDIT TRAINER';
          position: absolute;
          bottom: 0;
          left: 0;
          right: 0;
          background: linear-gradient(to top, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.7) 70%, transparent 100%);
          color: #FFDE00;
          font-size: clamp(0.8rem, 1.8vw, 1rem);
          font-weight: 900;
          text-align: center;
          padding: clamp(0.5rem, 1.5vh, 0.8rem);
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
          opacity: 0;
          transition: opacity 0.3s ease;
        }

        .trainer-image-container:hover::after {
          opacity: 1;
        }

        .trainer-image-container img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
        }

        .trainer-info-list {
          display: flex;
          flex-direction: column;
          gap: clamp(0.5rem, 1vh, 0.75rem);
        }

        .info-item {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: clamp(0.4rem, 1vh, 0.6rem) clamp(0.6rem, 1.5vw, 1rem);
          background: linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.08) 100%);
          border: 1px solid rgba(255,222,0,0.35);
          border-radius: clamp(8px, 1.5vw, 12px);
          font-size: clamp(0.9rem, 2vw, 1.1rem);
          font-weight: 700;
          color: white;
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .info-item.clickable {
          cursor: pointer;
          transition: all 0.3s ease;
          border-color: rgba(255,222,0,0.7);
          background: linear-gradient(135deg, rgba(59,76,202,0.3) 0%, rgba(46,63,160,0.2) 100%);
          box-shadow: 0 2px 6px rgba(0,0,0,0.3);
        }

        .info-item.clickable:hover {
          border-color: #FFDE00;
          background: linear-gradient(135deg, rgba(59,76,202,0.5) 0%, rgba(46,63,160,0.4) 100%);
          transform: translateY(-2px);
          box-shadow: 0 4px 10px rgba(0,0,0,0.4);
        }

        .info-item.clickable:active {
          transform: translateY(0);
        }

        .info-item-label {
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.3px, 0.2vw, 0.5px);
          flex-shrink: 0;
        }

        .info-item-value {
          text-align: right;
          word-wrap: break-word;
          overflow-wrap: break-word;
          max-width: 60%;
        }

        .info-item-double {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: clamp(0.5rem, 1vh, 0.75rem);
        }

        .info-item-half {
          display: flex;
          justify-content: center;
          align-items: center;
          gap: clamp(0.3rem, 0.8vw, 0.5rem);
          padding: clamp(0.4rem, 1vh, 0.6rem) clamp(0.6rem, 1.5vw, 1rem);
          background: linear-gradient(135deg, rgba(255,255,255,0.15) 0%, rgba(255,255,255,0.08) 100%);
          border: 1px solid rgba(255,222,0,0.35);
          border-radius: clamp(8px, 1.5vw, 12px);
          font-size: clamp(0.9rem, 2vw, 1.1rem);
          font-weight: 700;
          color: white;
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .info-item-half .info-item-label {
          font-size: clamp(0.9rem, 2vw, 1.1rem);
        }

        .info-item-half span:not(.info-item-label) {
          font-size: clamp(0.9rem, 2vw, 1.1rem);
        }

        .info-buttons-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: clamp(0.5rem, 1vh, 0.75rem);
        }

        .info-button.full-width {
          grid-column: 1 / -1;
        }

        .info-button {
          padding: clamp(0.5rem, 1.2vh, 0.75rem) clamp(0.3rem, 0.8vw, 0.5rem);
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          border: 2px solid var(--border-accent);
          border-radius: clamp(6px, 1vw, 8px);
          color: white;
          font-size: clamp(0.65rem, 1.4vw, 0.85rem);
          font-weight: 700;
          text-transform: uppercase;
          letter-spacing: 0.2px;
          cursor: pointer;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          box-shadow: 0 3px 8px rgba(0,0,0,0.3);
          text-shadow: 0 1px 3px rgba(0,0,0,0.4);
          overflow: hidden;
          text-overflow: ellipsis;
          min-width: 0;
          white-space: nowrap;
        }

        .info-button.allow-wrap {
          white-space: normal;
          overflow: visible;
          text-overflow: clip;
          line-height: 1.2;
        }

        .info-button:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4),
                      0 0 15px rgba(255,222,0,0.4);
          border-color: #FFC700;
        }

        .info-button:active {
          transform: translateY(0);
        }

        .right-column {
          display: flex;
          flex-direction: column;
          gap: clamp(0.75rem, 1.5vh, 1rem);
          padding-top: clamp(3rem, 6vh, 4rem);
        }

        /* Stats Row 1: AC, HP, VP - Medium boxes with HP/VP current values */
        .stat-main-container {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: clamp(0.6rem, 2vw, 1rem);
          margin-bottom: clamp(0.5rem, 1vh, 0.75rem);
        }

        .stat-box-wrapper {
          display: flex;
          flex-direction: column;
          align-items: center;
        }

        .stat-box-wrapper:nth-child(1) {
          grid-column: 1 / 3;
        }

        .stat-box-wrapper:nth-child(2) {
          grid-column: 3 / 5;
        }

        .stat-box-wrapper:nth-child(3) {
          grid-column: 5 / 7;
        }

        .stat-label-box {
          font-weight: 900;
          color: white;
          font-size: clamp(0.8rem, 1.8vw, 1rem);
          margin-bottom: clamp(0.3rem, 0.8vh, 0.4rem);
          text-shadow: 0 2px 5px rgba(0,0,0,0.8);
          text-transform: uppercase;
          letter-spacing: clamp(0.3px, 0.3vw, 1px);
        }

        .stat-box {
          display: flex;
          align-items: center;
          justify-content: center;
          width: clamp(50px, 9vw, 70px);
          height: clamp(50px, 9vw, 70px);
          background: linear-gradient(135deg, #FFDE00 0%, #FFC700 100%);
          color: black;
          border-radius: clamp(10px, 2vw, 15px);
          border: clamp(2px, 0.5vw, 4px) solid #333;
          font-size: clamp(1.4rem, 2.8vw, 2rem);
          font-weight: 900;
          box-shadow: 0 8px 20px rgba(0,0,0,0.5),
                      inset 0 -3px 0 rgba(0,0,0,0.2);
        }

        .current-stat-box {
          display: flex;
          align-items: center;
          justify-content: center;
          width: clamp(45px, 7vw, 60px);
          height: clamp(45px, 7vw, 60px);
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          color: white;
          border-radius: clamp(8px, 1.8vw, 12px);
          border: clamp(2px, 0.4vw, 3px) solid #333;
          font-size: clamp(1.2rem, 2.5vw, 1.6rem);
          font-weight: 900;
          box-shadow: 0 6px 15px rgba(0,0,0,0.5),
                      inset 0 -2px 0 rgba(0,0,0,0.3);
          margin-top: clamp(-8px, -1vh, -10px);
          cursor: pointer;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
        }

        .current-stat-box:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 20px rgba(0,0,0,0.6),
                      0 0 15px rgba(59,76,202,0.5);
        }

        .current-stat-box:active {
          transform: translateY(0);
        }

        /* Stats Row 2: STR, DEX, CON, INT, WIS, CHA - Smaller boxes with modifiers */
        .ability-container {
          display: grid;
          grid-template-columns: repeat(6, 1fr);
          gap: clamp(0.6rem, 2vw, 1rem);
          margin-bottom: clamp(0.5rem, 1.2vh, 0.75rem);
        }

        .ability-group {
          display: flex;
          flex-direction: column;
          align-items: center;
        }

        .ability-label {
          font-weight: 900;
          font-size: clamp(0.75rem, 1.6vw, 0.95rem);
          margin-bottom: clamp(0.25rem, 0.8vh, 0.4rem);
          color: white;
          text-shadow: 0 2px 5px rgba(0,0,0,0.8);
          text-transform: uppercase;
          letter-spacing: clamp(0.2px, 0.25vw, 0.6px);
        }

        .ability-box {
          display: flex;
          align-items: center;
          justify-content: center;
          width: clamp(45px, 8vw, 60px);
          height: clamp(45px, 8vw, 60px);
          background: linear-gradient(135deg, #FFDE00 0%, #FFC700 100%);
          color: black;
          border-radius: clamp(8px, 1.8vw, 12px);
          border: clamp(2px, 0.4vw, 3px) solid #333;
          font-size: clamp(1.2rem, 2.5vw, 1.7rem);
          font-weight: 900;
          box-shadow: 0 8px 20px rgba(0,0,0,0.5),
                      inset 0 -3px 0 rgba(0,0,0,0.2);
        }

        .modifier-box {
          display: flex;
          align-items: center;
          justify-content: center;
          width: clamp(38px, 6.5vw, 50px);
          height: clamp(38px, 6.5vw, 50px);
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
          border-radius: clamp(7px, 1.4vw, 10px);
          border: clamp(2px, 0.4vw, 3px) solid #333;
          font-size: clamp(1rem, 2vw, 1.4rem);
          font-weight: 900;
          box-shadow: 0 6px 15px rgba(0,0,0,0.5),
                      inset 0 -2px 0 rgba(0,0,0,0.3);
          margin-top: clamp(-8px, -1vh, -10px);
        }

        /* Skills Table */
        .skills-container {
          width: 100%;
        }

        .skills-container h3 {
          margin-bottom: clamp(0.75rem, 2vh, 1rem);
          color: white;
          text-shadow: 0 2px 5px rgba(0,0,0,0.8);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.4vw, 1px);
          font-size: clamp(1.2rem, 2.5vw, 1.6rem);
          text-align: center;
        }

        .skills-grid {
          display: grid;
          grid-template-columns: repeat(3, 1fr);
          gap: clamp(0.35rem, 1.1vw, 0.55rem);
          padding: clamp(0.45rem, 1.35vw, 0.7rem);
          border-radius: clamp(9px, 1.75vw, 13px);
          background: linear-gradient(135deg, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.03) 100%);
        }

        .skill-item {
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: clamp(0.3rem, 0.7vh, 0.45rem) clamp(0.5rem, 1.2vw, 0.75rem);
          border: clamp(2px, 0.3vw, 2.5px) solid #333;
          border-radius: clamp(6px, 1.2vw, 9px);
          text-align: center;
          background: linear-gradient(135deg, rgba(100,100,100,0.4) 0%, rgba(80,80,80,0.4) 100%);
          font-size: clamp(0.6rem, 1.2vw, 0.7rem);
          font-weight: 700;
          color: rgba(255,255,255,0.5);
          box-shadow: 0 3px 7px rgba(0,0,0,0.3);
          transition: all 0.3s ease;
          min-width: 0;
        }

        .skill-item.unlocked {
          background: linear-gradient(135deg, #FFDE00 0%, #FFC700 100%);
          color: black;
          border-color: #333;
          box-shadow: 0 5px 12px rgba(0,0,0,0.4),
                      0 0 9px rgba(255,222,0,0.5);
        }

        /* Expertise: left 50% yellow (proficient), right 50% purple */
        .skill-item.double-proficiency {
          background: linear-gradient(to right, #FFDE00 0%, #FFC700 50%, #7B2FBE 50%, #5E1FA0 100%);
          color: black;
          border-color: #333;
          box-shadow: 0 5px 12px rgba(0,0,0,0.4), 0 0 9px rgba(123,47,190,0.4);
        }

        /* Observant passive: right 1/3 dark green */
        .skill-item.passive-bonus.unlocked {
          background: linear-gradient(to right, #FFDE00 0%, #FFC700 66.66%, #1a6b2e 66.66%, #145422 100%);
          color: black;
          border-color: #333;
          box-shadow: 0 5px 12px rgba(0,0,0,0.4), 0 0 9px rgba(26,107,46,0.4);
        }
        .skill-item.passive-bonus:not(.unlocked) {
          background: linear-gradient(to right, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0.03) 66.66%, #1a6b2e 66.66%, #145422 100%);
          color: rgba(255,255,255,0.85);
          border-color: #1a6b2e;
        }

        .skill-name {
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.12px, 0.11vw, 0.27px);
          font-size: clamp(0.6rem, 1.2vw, 0.7rem);
        }

        .skill-modifier {
          font-size: clamp(0.55rem, 1.1vw, 0.65rem);
          opacity: 0.8;
          margin-top: clamp(1.25px, 0.22vh, 2.25px);
        }

        /* Popup Modal Styles */
        .popup-overlay {
          display: none;
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background: rgba(0, 0, 0, 0.7);
          z-index: 2000;
          justify-content: center;
          align-items: center;
          backdrop-filter: blur(3px);
        }

        .popup-overlay.active {
          display: flex;
        }

        .popup-content {
          background: linear-gradient(160deg, var(--surface-solid) 0%, var(--surface-solid-deep) 100%);
          border: 2px solid var(--border-accent);
          border-radius: clamp(15px, 3vw, 20px);
          padding: clamp(1.5rem, 3vw, 2.5rem);
          max-width: min(90vw, 600px);
          max-height: 80vh;
          overflow-y: auto;
          position: relative;
          box-shadow: 0 15px 40px rgba(0,0,0,0.8);
        }

        .popup-header {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          padding-bottom: clamp(0.75rem, 1.5vh, 1rem);
          border-bottom: 1px solid var(--border-accent);
        }

        .popup-title {
          font-size: clamp(1.3rem, 3vw, 1.8rem);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
          color: #FFDE00;
          text-shadow: 0 2px 4px rgba(0,0,0,0.8);
        }

        .popup-close {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
          border: clamp(2px, 0.4vw, 3px) solid #333;
          border-radius: 50%;
          width: clamp(35px, 7vw, 45px);
          height: clamp(35px, 7vw, 45px);
          font-size: clamp(1.2rem, 2.5vw, 1.6rem);
          font-weight: bold;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          flex-shrink: 0;
        }

        .popup-close:hover {
          transform: scale(1.1) rotate(90deg);
          box-shadow: 0 5px 15px rgba(0,0,0,0.4);
        }

        .popup-body {
          color: #e0e0e0;
          font-size: clamp(0.95rem, 2vw, 1.1rem);
          line-height: 1.6;
        }

        /* Money Popup Styles */
        .money-display-box {
          display: flex;
          justify-content: space-between;
          align-items: center;
          padding: clamp(1rem, 2vh, 1.5rem);
          background: linear-gradient(135deg, rgba(255,222,0,0.15) 0%, rgba(255,222,0,0.08) 100%);
          border: 1px solid rgba(255,222,0,0.35);
          border-radius: clamp(10px, 2vw, 15px);
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
        }

        .money-label {
          font-weight: 700;
          color: #e0e0e0;
          font-size: clamp(1rem, 2.2vw, 1.2rem);
        }

        .money-amount {
          font-weight: 900;
          color: #FFDE00;
          font-size: clamp(1.4rem, 3vw, 1.8rem);
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .money-input-container {
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          display: flex;
          align-items: stretch;
          gap: clamp(0.5rem, 1vw, 0.75rem);
        }

        /* − and + either side of the amount: a step of 1, held down it keeps going (faster) */
        .money-step {
          flex: none;
          width: clamp(3rem, 9vw, 3.6rem);
          border: 2px solid rgba(255,255,255,0.2);
          border-radius: clamp(8px, 1.5vw, 12px);
          background: rgba(255,255,255,0.08);
          color: white;
          font-size: clamp(1.5rem, 3.2vw, 1.9rem);
          font-weight: 900;
          line-height: 1;
          cursor: pointer;
          touch-action: manipulation;
          user-select: none;
          -webkit-user-select: none;
        }

        .money-step:hover {
          border-color: #FFDE00;
        }

        .money-step:active {
          background: rgba(255,222,0,0.2);
        }

        .money-input {
          flex: 1;
          min-width: 0;
          width: 100%;
          padding: clamp(0.75rem, 1.5vh, 1rem);
          background: rgba(0,0,0,0.3);
          border: 2px solid rgba(255,255,255,0.2);
          border-radius: clamp(8px, 1.5vw, 12px);
          color: white;
          font-size: clamp(1.1rem, 2.4vw, 1.4rem);
          font-weight: 700;
          text-align: center;
        }

        .money-input:focus {
          outline: none;
          border-color: #FFDE00;
        }

        .money-buttons {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: clamp(0.75rem, 1.5vw, 1rem);
        }

        .money-btn {
          padding: clamp(0.75rem, 1.5vh, 1rem);
          border: none;
          border-radius: clamp(8px, 1.5vw, 12px);
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          font-weight: 900;
          text-transform: uppercase;
          cursor: pointer;
          transition: all 0.3s ease;
        }

        .money-btn-add {
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          color: white;
        }

        .money-btn-add:hover {
          transform: translateY(-2px);
          box-shadow: 0 4px 12px rgba(76,175,80,0.4);
        }

        .money-btn-remove {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
        }

        .money-btn-remove:hover {
          transform: translateY(-2px);
          box-shadow: 0 4px 12px rgba(238,21,21,0.4);
        }

        .popup-item {
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          padding: clamp(0.75rem, 1.5vw, 1rem);
          background: linear-gradient(135deg, rgba(255,222,0,0.12) 0%, rgba(255,222,0,0.06) 100%);
          border: 1px solid rgba(255,222,0,0.35);
          border-radius: clamp(8px, 1.5vw, 12px);
        }

        .popup-item-title {
          font-weight: 900;
          font-size: clamp(1.05rem, 2.2vw, 1.2rem);
          margin-bottom: clamp(0.3rem, 0.8vh, 0.5rem);
          color: #FFDE00;
          text-transform: uppercase;
          text-shadow: 0 1px 3px rgba(0,0,0,0.6);
        }

        .popup-item-effect {
          font-size: clamp(0.9rem, 1.9vw, 1rem);
          color: #c0c0c0;
        }

        .popup-item-locked {
          opacity: 0.6;
          background: linear-gradient(135deg, rgba(150,150,150,0.15) 0%, rgba(150,150,150,0.08) 100%);
          border-color: rgba(150,150,150,0.3);
        }

        .popup-item-locked .popup-item-title {
          color: #888;
        }

        .popup-item-locked .popup-item-effect {
          color: #777;
          font-style: italic;
        }

        .popup-category-title {
          font-size: clamp(1.1rem, 2.3vw, 1.3rem);
          font-weight: 900;
          text-transform: uppercase;
          color: #FFDE00;
          margin: clamp(1rem, 2vh, 1.5rem) 0 clamp(0.5rem, 1vh, 0.75rem) 0;
          padding-bottom: clamp(0.3rem, 0.8vh, 0.5rem);
          border-bottom: clamp(2px, 0.4vw, 3px) solid rgba(255,222,0,0.3);
          letter-spacing: clamp(0.5px, 0.2vw, 1px);
          text-shadow: 0 1px 3px rgba(0,0,0,0.6);
        }

        .popup-category-title:first-child {
          margin-top: 0;
        }

        /* Trainer Buffs specific styles */
        .skill-item-container {
          border: 1px solid rgba(255,222,0,0.35);
          border-radius: clamp(8px, 1.5vw, 12px);
          margin: clamp(0.75rem, 1.5vh, 1rem);
          padding: clamp(0.75rem, 1.5vw, 1rem);
          width: 95%;
          box-sizing: border-box;
          background: linear-gradient(135deg, rgba(255,222,0,0.12) 0%, rgba(255,222,0,0.06) 100%);
        }

        .skill-name-header {
          text-align: center;
          font-weight: 900;
          font-size: clamp(1.05rem, 2.2vw, 1.2rem);
          margin-bottom: clamp(0.5rem, 1vh, 0.75rem);
          color: #FFDE00;
          text-transform: uppercase;
          text-shadow: 0 1px 3px rgba(0,0,0,0.6);
        }

        .skill-effect-box {
          border: 1px solid rgba(255,222,0,0.3);
          border-radius: clamp(5px, 1vw, 8px);
          padding: clamp(0.6rem, 1.2vw, 0.8rem);
          text-align: left;
          height: auto;
          background: rgba(0,0,0,0.2);
          color: #e0e0e0;
          font-size: clamp(0.9rem, 1.9vw, 1rem);
          line-height: 1.5;
          box-shadow: 0 2px 5px rgba(0,0,0,0.2);
        }

        .skill-header-row {
          display: flex;
          justify-content: space-between;
          align-items: center;
          margin-bottom: clamp(0.5rem, 1vh, 0.75rem);
        }

        .charge-dots {
          display: flex;
          gap: clamp(4px, 0.8vw, 6px);
          align-items: center;
        }

        .charge-dot {
          width: clamp(10px, 2vw, 14px);
          height: clamp(10px, 2vw, 14px);
          border-radius: 50%;
          display: inline-block;
          box-shadow: 0 2px 4px rgba(0,0,0,0.3);
        }

        .charge-dot.filled {
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          border: 2px solid var(--border-accent);
          box-shadow: 0 0 8px rgba(76,175,80,0.6);
        }

        .charge-dot.empty {
          background: rgba(100,100,100,0.4);
          border: 2px solid rgba(150,150,150,0.5);
        }

        .use-buff-button {
          margin-top: clamp(0.5rem, 1vh, 0.75rem);
          padding: clamp(0.5rem, 1vh, 0.75rem) clamp(1rem, 2vw, 1.5rem);
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          color: white;
          border: 2px solid var(--border-accent);
          border-radius: clamp(8px, 1.5vw, 12px);
          font-size: clamp(0.95rem, 2vw, 1.1rem);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.2vw, 1px);
          cursor: pointer;
          box-shadow: 0 clamp(3px, 0.8vh, 5px) clamp(8px, 1.5vh, 12px) rgba(0,0,0,0.3);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          width: 100%;
        }

        .use-buff-button:hover:not(:disabled) {
          transform: translateY(-2px);
          box-shadow: 0 clamp(5px, 1vh, 8px) clamp(12px, 2vh, 18px) rgba(0,0,0,0.4),
                      0 0 clamp(15px, 2.5vh, 20px) rgba(76,175,80,0.5);
        }

        .use-buff-button:active:not(:disabled) {
          transform: translateY(0);
        }

        .use-buff-button:disabled {
          background: linear-gradient(135deg, #666 0%, #555 100%);
          border-color: #888;
          cursor: not-allowed;
          opacity: 0.6;
        }


        /* Special Inventory Popup Styles */
        #inventoryPopup .popup-content {
          max-width: min(90vw, 900px);
          height: 82vh;
          max-height: 85vh;
          padding: 0;
          overflow: hidden;
          display: flex;
          flex-direction: column;
        }

        .inventory-popup-content {
          display: flex;
          flex: 1;
          min-height: 0;
          overflow: hidden;
        }

        .inventory-sidebar {
          width: clamp(280px, 35%, 400px);
          background: linear-gradient(135deg, #2c2c2c 0%, #252525 100%);
          color: white;
          display: flex;
          flex-direction: column;
          border-right: clamp(2px, 0.4vw, 3px) solid #333;
          overflow: hidden;
        }

        .inventory-title {
          padding: clamp(1rem, 2vh, 1.5rem);
          margin: 0;
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
          font-size: clamp(1.4rem, 3vw, 1.8rem);
          font-weight: 900;
          text-align: center;
          border-bottom: clamp(2px, 0.4vw, 3px) solid #333;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
          text-shadow: 0 2px 4px rgba(0,0,0,0.5);
        }

        .inventory-search-wrapper {
          padding: clamp(0.6rem, 1.2vh, 0.9rem) clamp(0.8rem, 1.5vw, 1.2rem);
          background: #2c2c2c;
          border-bottom: 1px solid #444;
        }

        .inventory-search-input {
          width: 100%;
          box-sizing: border-box;
          padding: clamp(0.45rem, 1vh, 0.65rem) clamp(0.7rem, 1.4vw, 1rem);
          background: #1e1e1e;
          border: 1px solid #555;
          border-radius: 6px;
          color: #eee;
          font-size: clamp(0.8rem, 1.7vw, 0.95rem);
          outline: none;
          transition: border-color 0.2s;
        }

        .inventory-search-input::placeholder {
          color: #777;
        }

        .inventory-search-input:focus {
          border-color: #EE1515;
        }

        .inventory-search-results {
          list-style: none;
          padding: 0;
          margin: 0;
          overflow-y: auto;
          flex: 1;
          display: none;
        }

        .inventory-search-results.active {
          display: block;
        }

        .inventory-search-results .inventory-list-item {
          padding-left: clamp(1.2rem, 2.5vw, 1.6rem);
          border-bottom: 1px solid #333;
        }

        .inventory-search-no-results {
          padding: 2rem;
          text-align: center;
          color: #777;
          font-size: 0.9rem;
        }

        .inventory-categories {
          list-style: none;
          padding: 0;
          margin: 0;
          overflow-y: auto;
          flex: 1;
        }

        .category-header {
          padding: clamp(0.9rem, 2vh, 1.2rem) clamp(1.2rem, 2.5vw, 1.6rem);
          background-color: #3a3a3a;
          cursor: pointer;
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1px solid #444;
          transition: all 0.2s ease;
          font-size: clamp(0.85rem, 1.9vw, 1.1rem);
          font-weight: 700;
        }

        .category-header:hover {
          background-color: #4a4a4a;
          padding-left: clamp(1.4rem, 3vw, 1.8rem);
        }

        .category-header.active {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
        }

        .arrow {
          transition: transform 0.2s ease;
          font-size: clamp(0.8rem, 1.8vw, 1rem);
        }

        .category-header.active .arrow {
          transform: rotate(90deg);
        }

        .item-list {
          background-color: #2c2c2c;
          padding: 0;
          max-height: 0;
          overflow: hidden;
          transition: max-height 0.3s ease;
        }

        .item-list.expanded {
          max-height: 500px;
          overflow-y: auto;
        }

        .inventory-list-item {
          padding: clamp(0.7rem, 1.5vh, 0.9rem) clamp(1.7rem, 3.5vw, 2.2rem);
          cursor: pointer;
          transition: all 0.2s ease;
          border-left: clamp(3px, 0.6vw, 4px) solid transparent;
          color: #ddd;
          font-size: clamp(0.8rem, 1.8vw, 0.95rem);
        }

        .inventory-held-by { font-size: 0.85em; opacity: 0.8; }

        .inventory-list-item:hover {
          background-color: #3a3a3a;
          border-left-color: #EE1515;
          color: white;
        }

        .inventory-list-item.selected {
          background-color: #EE1515;
          color: white;
          border-left-color: white;
          font-weight: 700;
        }

        .inventory-main {
          flex: 1;
          display: flex;
          flex-direction: column;
          padding: clamp(1.5rem, 3vw, 2rem);
          background: linear-gradient(160deg, var(--surface-solid) 0%, var(--surface-solid-deep) 100%);
          overflow: hidden;
        }

        .item-info-card {
          flex: 1;
          display: flex;
          flex-direction: column;
          background: linear-gradient(135deg, #353535 0%, #2d2d2d 100%);
          border-radius: clamp(10px, 2vw, 15px);
          padding: clamp(1.2rem, 2.5vw, 2rem);
          box-shadow: 0 clamp(4px, 1vh, 8px) clamp(15px, 3vw, 25px) rgba(0,0,0,0.5);
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
          overflow-y: auto;
          border: 1px solid rgba(255,222,0,0.35);
        }

        .item-name {
          font-size: clamp(1.5rem, 3.5vw, 2rem);
          color: #FFDE00;
          margin: 0;
          padding-bottom: clamp(0.6rem, 1.2vh, 1rem);
          border-bottom: clamp(2px, 0.4vw, 3px) solid rgba(255,222,0,0.3);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.5px, 0.3vw, 1px);
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .item-details {
          display: flex;
          flex-direction: column;
          gap: clamp(1rem, 2vh, 1.5rem);
          flex: 1;
        }

        .detail-section {
          flex: 1;
        }

        .detail-section h4 {
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          color: #FFDE00;
          margin: 0 0 clamp(0.5rem, 1vh, 0.75rem) 0;
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.3px, 0.2vw, 0.5px);
        }

        .detail-section p {
          font-size: clamp(0.95rem, 2.1vw, 1.1rem);
          color: #c0c0c0;
          line-height: 1.6;
          margin: 0;
        }

        .detail-divider {
          height: clamp(2px, 0.4vw, 3px);
          background: linear-gradient(90deg, transparent 0%, rgba(255,222,0,0.3) 50%, transparent 100%);
        }

        .inventory-close {
          position: absolute;
          top: clamp(15px, 3vh, 20px);
          right: clamp(15px, 3vw, 20px);
          width: clamp(35px, 7vw, 45px);
          height: clamp(35px, 7vw, 45px);
          background: linear-gradient(135deg, #757575 0%, #616161 100%);
          color: white;
          border: 2px solid var(--border-accent);
          border-radius: 50%;
          font-size: clamp(1.5rem, 3.5vw, 2rem);
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          transition: all 0.3s ease;
          z-index: 10;
        }

        .inventory-close:hover {
          transform: scale(1.1) rotate(90deg);
          background: linear-gradient(135deg, #616161 0%, #505050 100%);
          box-shadow: 0 0 clamp(15px, 3vw, 25px) rgba(255,222,0,0.6);
        }

        .inventory-actions {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: clamp(0.5rem, 1vw, 0.75rem);
        }

        .inventory-actions-row {
          display: flex;
          gap: clamp(0.5rem, 1vw, 0.75rem);
          justify-content: center;
        }

        .inventory-actions .action-btn {
          display: flex;
          flex-direction: row;
          align-items: center;
          justify-content: center;
          gap: clamp(0.3rem, 0.6vw, 0.5rem);
          padding: clamp(0.5rem, 1.1vh, 0.75rem) clamp(0.75rem, 1.5vw, 1rem);
          border: clamp(2px, 0.3vw, 2.5px) solid #333;
          border-radius: clamp(8px, 1.5vw, 12px);
          cursor: pointer;
          transition: all 0.3s ease;
          font-size: clamp(0.8rem, 1.7vw, 0.95rem);
          font-weight: 900;
          text-transform: uppercase;
          letter-spacing: clamp(0.2px, 0.15vw, 0.4px);
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          color: white;
        }

        .inventory-actions .action-btn.full-width {
          width: 100%;
        }

        .inventory-actions .action-btn:hover:not(:disabled) {
          transform: translateY(-2px);
          box-shadow: 0 clamp(4px, 1vh, 6px) clamp(12px, 2.5vw, 18px) rgba(0,0,0,0.4),
                      0 0 clamp(10px, 2vw, 15px) rgba(59,76,202,0.5);
        }

        .inventory-actions .action-btn:disabled {
          opacity: 0.4;
          cursor: not-allowed;
        }

        .btn-icon {
          font-size: clamp(0.9rem, 1.9vw, 1.1rem);
        }

        .btn-text {
          font-size: clamp(0.75rem, 1.6vw, 0.9rem);
        }

        /* Inventory Action Modals */
        .inventory-modal {
          display: none;
          position: fixed;
          top: 0;
          left: 0;
          width: 100%;
          height: 100%;
          background-color: rgba(0, 0, 0, 0.6);
          z-index: 2100;
          backdrop-filter: blur(5px);
          animation: fadeIn 0.2s ease;
        }

        .inventory-modal-content {
          position: absolute;
          top: 50%;
          left: 50%;
          transform: translate(-50%, -50%);
          width: 90%;
          max-width: clamp(400px, 80vw, 700px);
          background: linear-gradient(160deg, var(--surface-solid) 0%, var(--surface-solid-deep) 100%);
          border: 2px solid var(--border-accent);
          border-radius: clamp(15px, 3vw, 25px);
          box-shadow: 0 15px 40px rgba(0,0,0,0.8);
          overflow: hidden;
          animation: slideIn 0.3s ease;
        }

        @keyframes fadeIn {
          from { opacity: 0; }
          to { opacity: 1; }
        }

        @keyframes slideIn {
          from {
            opacity: 0;
            transform: translate(-50%, -45%);
          }
          to {
            opacity: 1;
            transform: translate(-50%, -50%);
          }
        }

        .modal-header {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          padding: clamp(1rem, 2.5vh, 1.5rem) clamp(1.5rem, 3vw, 2rem);
          border-bottom: 1px solid var(--border-accent);
        }

        .modal-header h2 {
          color: white;
          margin: 0;
          font-size: clamp(1.3rem, 2.8vw, 1.8rem);
          font-weight: 900;
          text-transform: uppercase;
          text-align: center;
          text-shadow: 0 2px 8px rgba(0,0,0,0.6);
        }

        .modal-body {
          padding: clamp(1.5rem, 3vh, 2.5rem) clamp(1.5rem, 3vw, 2rem);
          max-height: 60vh;
          overflow-y: auto;
        }

        .modal-tabs {
          display: flex;
          border-bottom: 2px solid #444;
          margin-bottom: 1.2rem;
        }

        .modal-tab {
          flex: 1;
          padding: 0.55rem 1rem;
          background: none;
          border: none;
          border-bottom: 3px solid transparent;
          color: #aaa;
          font-size: clamp(0.85rem, 1.9vw, 1rem);
          font-weight: 700;
          text-transform: uppercase;
          cursor: pointer;
          transition: all 0.2s;
          margin-bottom: -2px;
        }

        .modal-tab.active {
          color: #FFDE00;
          border-bottom-color: #FFDE00;
        }

        .form-group textarea {
          width: 100%;
          padding: clamp(0.8rem, 1.8vh, 1.2rem) clamp(1rem, 2vw, 1.5rem);
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: clamp(2px, 0.4vw, 3px) solid #555;
          border-radius: clamp(8px, 1.5vw, 12px);
          color: white;
          font-size: clamp(0.9rem, 2vw, 1.1rem);
          font-weight: 600;
          box-sizing: border-box;
          resize: vertical;
          min-height: 80px;
          transition: all 0.3s ease;
          font-family: inherit;
        }

        .form-group textarea:focus {
          outline: none;
          border-color: #FFDE00;
          box-shadow: 0 0 0 clamp(2px, 0.4vw, 3px) rgba(255,222,0,0.3);
        }

        .form-group {
          margin-bottom: clamp(1.2rem, 2.5vh, 1.8rem);
          position: relative;
        }

        .form-group label {
          display: block;
          color: #FFDE00;
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          font-weight: 900;
          margin-bottom: clamp(0.5rem, 1vh, 0.75rem);
          text-transform: uppercase;
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .form-group input[type="text"],
        .form-group input[type="number"] {
          width: 100%;
          padding: clamp(0.8rem, 1.8vh, 1.2rem) clamp(1rem, 2vw, 1.5rem);
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: clamp(2px, 0.4vw, 3px) solid #555;
          border-radius: clamp(8px, 1.5vw, 12px);
          color: white;
          font-size: clamp(1rem, 2.2vw, 1.3rem);
          font-weight: 700;
          box-sizing: border-box;
          transition: all 0.3s ease;
        }

        .form-group input:focus {
          outline: none;
          border-color: #FFDE00;
          box-shadow: 0 0 0 clamp(2px, 0.4vw, 3px) rgba(255,222,0,0.3);
        }

        .custom-select {
          position: relative;
          width: 100%;
        }

        .custom-select-trigger {
          padding: clamp(0.8rem, 1.8vh, 1.2rem) clamp(1rem, 2vw, 1.5rem);
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: clamp(2px, 0.4vw, 3px) solid #555;
          border-radius: clamp(8px, 1.5vw, 12px);
          color: white;
          font-size: clamp(1rem, 2.2vw, 1.3rem);
          font-weight: 700;
          cursor: pointer;
          transition: all 0.3s ease;
          user-select: none;
        }

        .custom-select-trigger::after {
          content: '▼';
          float: right;
          font-size: 0.7em;
          margin-top: 0.2em;
          color: #FFDE00;
        }

        .custom-select.open .custom-select-trigger {
          border-color: #FFDE00;
          box-shadow: 0 0 0 clamp(2px, 0.4vw, 3px) rgba(255,222,0,0.3);
          border-radius: clamp(8px, 1.5vw, 12px) clamp(8px, 1.5vw, 12px) 0 0;
        }

        .custom-select-options {
          display: none;
          position: absolute;
          top: 100%;
          left: 0;
          right: 0;
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: 2px solid var(--border-accent);
          border-top: none;
          border-radius: 0 0 clamp(8px, 1.5vw, 12px) clamp(8px, 1.5vw, 12px);
          max-height: clamp(150px, 30vh, 250px);
          overflow-y: auto;
          z-index: 10;
        }

        .custom-select.open .custom-select-options {
          display: block;
        }

        .custom-select-option {
          padding: clamp(0.6rem, 1.4vh, 1rem) clamp(1rem, 2vw, 1.5rem);
          color: white;
          font-size: clamp(0.9rem, 2vw, 1.1rem);
          font-weight: 600;
          cursor: pointer;
          transition: background 0.2s ease;
        }

        .custom-select-option:hover {
          background: rgba(255, 222, 0, 0.15);
        }

        .custom-select-option.selected {
          background: rgba(255, 222, 0, 0.25);
          color: #FFDE00;
        }

        /* Autocomplete Dropdown */
        .autocomplete-dropdown {
          position: absolute;
          top: 100%;
          left: 0;
          right: 0;
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: clamp(2px, 0.4vw, 3px) solid #555;
          border-top: none;
          border-radius: 0 0 clamp(8px, 1.5vw, 12px) clamp(8px, 1.5vw, 12px);
          max-height: clamp(200px, 40vh, 300px);
          overflow-y: auto;
          display: none;
          z-index: 9999;
          box-shadow: 0 8px 20px rgba(0,0,0,0.6);
        }

        .autocomplete-item {
          padding: clamp(0.8rem, 1.8vh, 1.2rem) clamp(1rem, 2vw, 1.5rem);
          cursor: pointer;
          transition: all 0.2s ease;
          border-bottom: 1px solid #444;
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          color: #e0e0e0;
          font-weight: 700;
        }

        .autocomplete-item:last-child {
          border-bottom: none;
        }

        .autocomplete-item:hover {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
        }

        /* Item Preview (for edit/remove modals) */
        .item-preview {
          padding: clamp(0.8rem, 1.8vh, 1.2rem) clamp(1rem, 2vw, 1.5rem);
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          border: 2px solid var(--border-accent);
          border-radius: clamp(8px, 1.5vw, 12px);
          color: #FFDE00;
          font-size: clamp(1.1rem, 2.4vw, 1.4rem);
          font-weight: 900;
          text-align: center;
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        /* Quantity Control */
        .quantity-control {
          display: flex;
          align-items: center;
          gap: clamp(0.5rem, 1vw, 1rem);
          justify-content: center;
        }

        .quantity-btn {
          width: clamp(40px, 8vw, 55px);
          height: clamp(40px, 8vw, 55px);
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          border: 2px solid var(--border-accent);
          border-radius: clamp(8px, 1.5vw, 12px);
          color: white;
          font-size: clamp(1.5rem, 3vw, 2rem);
          font-weight: 900;
          cursor: pointer;
          transition: all 0.3s ease;
          display: flex;
          align-items: center;
          justify-content: center;
        }

        .quantity-btn:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4),
                      0 0 15px rgba(59,76,202,0.6);
        }

        .quantity-btn:active {
          transform: translateY(0);
        }

        .quantity-input {
          width: clamp(80px, 15vw, 120px);
          text-align: center;
        }

        /* Modal Actions */
        .modal-actions {
          display: flex;
          gap: clamp(0.75rem, 1.5vw, 1rem);
          padding: clamp(1rem, 2vh, 1.5rem) clamp(1.5rem, 3vw, 2rem);
          background: linear-gradient(135deg, #252525 0%, #1a1a1a 100%);
          border-top: clamp(2px, 0.4vw, 3px) solid #333;
        }

        .modal-actions .action-btn {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: clamp(0.3rem, 0.8vh, 0.5rem);
          padding: clamp(0.8rem, 1.8vh, 1.2rem);
          border: clamp(2px, 0.4vw, 3px) solid #333;
          border-radius: clamp(10px, 2vw, 15px);
          cursor: pointer;
          transition: all 0.3s ease;
          font-weight: 900;
          text-transform: uppercase;
        }

        .modal-actions .action-btn.primary {
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          color: white;
        }

        .modal-actions .action-btn.primary:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4),
                      0 0 15px rgba(59,76,202,0.6);
        }

        .modal-actions .action-btn.secondary {
          background: linear-gradient(135deg, #666 0%, #555 100%);
          color: white;
        }

        .modal-actions .action-btn.secondary:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4);
        }

        .modal-actions .action-btn.danger {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
        }

        .modal-actions .action-btn.danger:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4),
                      0 0 15px rgba(238,21,21,0.6);
        }

        /* Confirmation Text */
        .confirmation-text {
          font-size: clamp(1.1rem, 2.4vw, 1.4rem);
          color: #e0e0e0;
          margin-bottom: clamp(1.5rem, 3vh, 2rem);
          text-align: center;
          line-height: 1.6;
        }

        .confirmation-text strong {
          color: #FFDE00;
          font-weight: 900;
        }

        @media (max-width: 768px) {
          .inventory-sidebar {
            width: clamp(200px, 40%, 280px);
          }

          .inventory-actions {
            grid-template-columns: repeat(3, 1fr);
          }
        }

        @media (max-width: 480px) {
          .inventory-sidebar {
            width: clamp(100px, 36%, 140px);
          }
          .inventory-title {
            font-size: 0.7rem;
            padding: 0.5rem 0.4rem;
            letter-spacing: 0;
          }
          .category-header {
            font-size: 0.62rem;
            padding: 0.5rem 0.5rem;
          }
          .inventory-list-item {
            font-size: 0.58rem;
            padding: 0.4rem 0.6rem;
          }
          .item-name {
            font-size: 0.85rem;
          }
          #selectedItemName {
            font-size: 0.85rem;
          }
        }

        .combat-tracker-container {
          display: flex;
          flex-direction: column;
          gap: clamp(1.5rem, 3vh, 2rem);
          padding: clamp(1rem, 2vh, 1.5rem);
        }

        .combat-stats-row {
          display: grid;
          grid-template-columns: 1fr 1fr;
          gap: clamp(1rem, 2vw, 1.5rem);
        }

        .combat-stat-column {
          display: flex;
          flex-direction: column;
          gap: clamp(0.5rem, 1vh, 0.75rem);
          align-items: center;
        }

        .combat-stat-label {
          font-weight: 900;
          font-size: clamp(1.1rem, 2.4vw, 1.4rem);
          color: #FFDE00;
          text-transform: uppercase;
          text-shadow: 0 2px 4px rgba(0,0,0,0.6);
        }

        .combat-stat-value {
          font-size: clamp(1.6rem, 3.5vw, 2.2rem);
          font-weight: 900;
          color: white;
          text-shadow: 2px 2px 4px rgba(0,0,0,0.6);
        }

        .combat-input {
          width: 100%;
          padding: clamp(0.6rem, 1.4vh, 0.9rem);
          border: clamp(2px, 0.4vw, 3px) solid #555;
          border-radius: clamp(8px, 1.5vw, 12px);
          font-size: clamp(1rem, 2.2vw, 1.2rem);
          font-weight: 700;
          text-align: center;
          background: linear-gradient(135deg, #3a3a3a 0%, #2d2d2d 100%);
          color: white;
          box-sizing: border-box;
        }

        .combat-input:focus {
          outline: none;
          border-color: #FFDE00;
          box-shadow: 0 0 0 clamp(2px, 0.4vw, 3px) rgba(255,222,0,0.3);
        }

        .combat-controls {
          display: flex;
          gap: clamp(0.75rem, 1.5vw, 1rem);
          margin-top: clamp(0.5rem, 1vh, 0.75rem);
        }

        .combat-button {
          flex: 1;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: clamp(0.3rem, 0.8vh, 0.5rem);
          padding: clamp(0.8rem, 1.8vh, 1.2rem);
          border: clamp(2px, 0.4vw, 3px) solid #333;
          border-radius: clamp(10px, 2vw, 15px);
          font-weight: 900;
          cursor: pointer;
          transition: all 0.3s ease;
          text-transform: uppercase;
        }

        .combat-button .btn-icon {
          font-size: clamp(1.2rem, 2.5vw, 1.5rem);
        }

        .combat-button .btn-text {
          font-size: clamp(0.85rem, 1.9vw, 1rem);
        }

        .combat-button.add {
          background: linear-gradient(135deg, #4CAF50 0%, #45A049 100%);
          color: white;
        }

        .combat-button.remove {
          background: linear-gradient(135deg, #EE1515 0%, #C91010 100%);
          color: white;
        }

        .combat-button.restore {
          background: linear-gradient(135deg, #3B4CCA 0%, #2E3FA0 100%);
          color: white;
        }

        .combat-button:hover {
          transform: translateY(-2px);
          box-shadow: 0 6px 15px rgba(0,0,0,0.4);
        }

        .combat-button:active {
          transform: translateY(0);
        }

        #backButton {
          position: fixed;
          top: clamp(15px, 3vh, 20px);
          left: clamp(15px, 3vw, 20px);
          background: var(--surface-glass);
          color: var(--text);
          width: clamp(45px, 9vw, 55px);
          height: clamp(45px, 9vw, 55px);
          border: 2px solid var(--border-accent);
          border-radius: 50%;
          font-size: clamp(1.5rem, 3.5vw, 2rem);
          font-weight: bold;
          cursor: pointer;
          box-shadow: 0 8px 20px rgba(0,0,0,0.3);
          transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1001;
          padding: 0;
        }

        #backButton:hover {
          transform: scale(1.15);
          box-shadow: 0 12px 30px rgba(0,0,0,0.4),
                      0 0 25px rgba(255,222,0,0.6);
          border-color: #FFC700;
        }

        #backButton:active {
          transform: scale(1.08);
        }

        /* Pokedex button, the page's top-right corner (scrolls away with the page): just the Pokedex itself, no circle */
        #pokedexButton {
          position: absolute;
          /* the page's own corner -- the page already sits as far in from the screen's edges as the back button */
          top: 0;
          right: 0;
          width: clamp(54px, 11vw, 66px);
          height: clamp(54px, 11vw, 66px);
          background: none;
          border: none;
          cursor: pointer;
          transition: transform 0.3s cubic-bezier(0.4, 0, 0.2, 1), filter 0.3s;
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 1001;
          padding: 0;
          filter: drop-shadow(0 4px 8px rgba(0,0,0,0.45));
        }

        #pokedexButton img {
          width: 100%;
          height: 100%;
          object-fit: contain;
        }

        #pokedexButton:hover {
          transform: scale(1.12);
          filter: drop-shadow(0 6px 12px rgba(0,0,0,0.5)) drop-shadow(0 0 10px rgba(255,222,0,0.6));
        }

        #pokedexButton:active {
          transform: scale(1.05);
        }

        /* Tablet Landscape and below - maintain 2 columns but adjust sizing */
        @media (max-width: 1024px) {
          .trainer-info-page {
            grid-template-columns: minmax(30%, 35%) 1fr;
            gap: clamp(1.5rem, 3vw, 2.5rem);
          }

          .ability-container {
            grid-template-columns: repeat(3, 1fr);
          }

          .skills-grid {
            grid-template-columns: repeat(auto-fit, minmax(clamp(120px, 18vw, 180px), 1fr));
          }
        }

        /* Tablet Portrait - still 2 columns but more compact */
        @media (max-width: 768px) {
          .trainer-info-page {
            grid-template-columns: minmax(35%, 40%) 1fr;
            gap: clamp(1rem, 2.5vw, 2rem);
            padding: clamp(1rem, 2vh, 1.5rem) clamp(0.75rem, 1.5vw, 1.5rem);
          }

          .ability-container {
            grid-template-columns: repeat(3, 1fr);
          }

          .skills-grid {
            grid-template-columns: repeat(3, 1fr);
          }
        }

        /* Mobile phones - still maintain 2 columns with larger left side */
        @media (max-width: 600px) {
          .trainer-info-page {
            grid-template-columns: minmax(40%, 45%) 1fr;
            gap: clamp(0.75rem, 2vw, 1.5rem);
            padding: clamp(1rem, 2vh, 1.5rem) clamp(0.5rem, 1vw, 1rem);
          }

          .ability-container {
            grid-template-columns: repeat(3, 1fr);
            gap: clamp(0.4rem, 1.5vw, 0.75rem);
          }

          .skills-grid {
            grid-template-columns: repeat(3, 1fr);
            gap: clamp(0.4rem, 1.2vw, 0.6rem);
          }

          .info-item {
            font-size: clamp(0.8rem, 1.8vw, 1rem);
            padding: clamp(0.3rem, 0.8vh, 0.5rem) clamp(0.5rem, 1.2vw, 0.8rem);
          }

          .info-item-half {
            font-size: clamp(0.8rem, 1.8vw, 1rem);
          }

          .info-item-half .info-item-label,
          .info-item-half span:not(.info-item-label) {
            font-size: clamp(0.8rem, 1.8vw, 1rem);
          }

          .info-button {
            font-size: clamp(0.6rem, 1.3vw, 0.8rem);
            padding: clamp(0.45rem, 1vh, 0.6rem) clamp(0.25rem, 0.6vw, 0.4rem);
          }
        }

        /* Small mobile phones - even more compact 2 columns */
        @media (max-width: 480px) {
          .trainer-info-page {
            grid-template-columns: minmax(42%, 48%) 1fr;
            gap: clamp(0.5rem, 1.5vw, 1rem);
            padding: clamp(0.75rem, 1.5vh, 1.25rem) clamp(0.4rem, 0.8vw, 0.75rem);
          }

          .ability-container {
            grid-template-columns: repeat(3, 1fr);
            gap: clamp(0.3rem, 1vw, 0.5rem);
          }

          .skills-grid {
            grid-template-columns: repeat(2, 1fr);
            gap: clamp(0.3rem, 1vw, 0.5rem);
          }

          .info-buttons-grid {
            grid-template-columns: repeat(2, 1fr);
            gap: clamp(0.4rem, 1vh, 0.6rem);
          }

          .stat-main-container {
            gap: clamp(0.5rem, 2vw, 1rem);
          }
        }

        /* Very small screens - final fallback single column if needed */
        @media (max-width: 360px) {
          .trainer-info-page {
            grid-template-columns: 1fr;
            gap: clamp(0.75rem, 2vh, 1rem);
          }

          .left-column {
            padding-top: clamp(5rem, 10vh, 6rem);
          }

          .right-column {
            padding-top: clamp(0.5rem, 1vh, 1rem);
          }

          .ability-container {
            grid-template-columns: repeat(3, 1fr);
          }

          .skills-grid {
            grid-template-columns: repeat(2, 1fr);
          }
        }

        /* Max Potential Selection Styles */
        .max-potential-grid {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
          gap: clamp(1rem, 2vw, 1.5rem);
          margin-bottom: clamp(1rem, 2vh, 1.5rem);
        }

        .max-potential-item {
          padding: clamp(1rem, 2vh, 1.5rem);
          background: linear-gradient(135deg, rgba(255, 255, 255, 0.9) 0%, rgba(245, 245, 245, 0.9) 100%);
          border: clamp(2px, 0.3vw, 3px) solid rgba(0, 0, 0, 0.1);
          border-radius: clamp(8px, 1.5vw, 12px);
          cursor: pointer;
          transition: all 0.3s ease;
          text-align: center;
        }

        .max-potential-item:hover {
          transform: translateY(-2px);
          border-color: #FFDE00;
          box-shadow: 0 4px 12px rgba(255, 222, 0, 0.3);
        }

        .max-potential-item.selected {
          background: linear-gradient(135deg, #FFDE00 0%, #FFC700 100%);
          border-color: #FFDE00;
          box-shadow: 0 4px 12px rgba(255, 222, 0, 0.5);
        }

        .max-potential-stat-name {
          font-size: clamp(1.1rem, 2vw, 1.3rem);
          font-weight: 800;
          margin-bottom: 0.5rem;
          color: #333;
        }

        .max-potential-item.selected .max-potential-stat-name {
          color: #000;
        }

        .max-potential-stat-effect {
          font-size: clamp(0.85rem, 1.5vw, 0.95rem);
          color: #666;
          line-height: 1.4;
        }

        .max-potential-item.selected .max-potential-stat-effect {
          color: #333;
        }
      </style>

      <!-- Back Button -->
      <button id="backButton">←</button>

      <!-- Pokedex Button -->
      <button id="pokedexButton" aria-label="Pokédex" title="Pokédex"><img src="assets/pokedex.png" alt=""></button>

      <!-- Trainer Name as Title -->
      <h1>${esc(trainerName)}</h1>

      <!-- Left Column: Image, Info List, and Buttons -->
      <div class="left-column">
        <div class="trainer-image-container" id="trainerImageButton">
          <img id="trainerImage" src="${esc(trainerImage)}" alt="${esc(trainerName)}" onerror="this.src='assets/Pokeball.png'">
        </div>

        <div class="trainer-info-list">
          <div class="info-item">
            <span class="info-item-label">Level:</span>
            <span class="info-item-value">${trainerLevel}</span>
          </div>
          <div class="info-item-double">
            <div class="info-item-half">
              <span class="info-item-label">HD:</span>
              <span>${trainerHD}</span>
            </div>
            <div class="info-item-half">
              <span class="info-item-label">VD:</span>
              <span>${trainerVD}</span>
            </div>
          </div>
          <div class="info-item">
            <span class="info-item-label">Speed:</span>
            <span class="info-item-value">${trainerSpeed} ft</span>
          </div>
          <div class="info-item">
            <span class="info-item-label">Initiative:</span>
            <span class="info-item-value">${trainerInitiative >= 0 ? '+' : ''}${trainerInitiative}</span>
          </div>
          <div class="info-item">
            <span class="info-item-label">Proficiency:</span>
            <span class="info-item-value">+${trainerProficiency}</span>
          </div>
          <div class="info-item">
            <span class="info-item-label">Saving Throws:</span>
            <span class="info-item-value">${trainerSavingThrows}</span>
          </div>
          <div class="info-item clickable" id="moneyButton">
            <span class="info-item-label">Money:</span>
            <span class="info-item-value" id="moneyDisplay">₽${trainerMoney}</span>
          </div>
          <div class="info-item">
            <span class="info-item-label">League Points:</span>
            <span class="info-item-value">${trainerLeaguePoints}</span>
          </div>
        </div>

        <div class="info-buttons-grid">
          <button class="info-button" id="inventoryButton">Inventory</button>
          <button class="info-button" id="gearButton">Gear</button>
          <button class="info-button" id="featsButton">Feats</button>
          <button class="info-button" id="affinityButton">Affinity</button>
          <button class="info-button allow-wrap" id="trainerBuffsButton">Trainer Buffs</button>
          <button class="info-button allow-wrap" id="trainerPathButton">Trainer Path</button>
          <button class="info-button full-width" id="specializationButton">Specialization</button>
        </div>
      </div>

      <!-- Right Column: Stats and Skills -->
      <div class="right-column">
        <!-- Row 1: AC, HP, VP -->
        <div class="stat-main-container">
          <div class="stat-box-wrapper">
            <div class="stat-label-box">AC</div>
            <div class="stat-box">${currentAC}</div>
          </div>
          <div class="stat-box-wrapper">
            <div class="stat-label-box">HP</div>
            <div class="stat-box">${trainerHP}</div>
            <div class="current-stat-box" id="currentHPButton" title="Click to open Combat Tracker">${currentHP}</div>
          </div>
          <div class="stat-box-wrapper">
            <div class="stat-label-box">VP</div>
            <div class="stat-box">${trainerVP}</div>
            <div class="current-stat-box" id="currentVPButton" title="Click to open Combat Tracker">${currentVP}</div>
          </div>
        </div>

        <!-- Row 2: STR, DEX, CON, INT, WIS, CHA -->
        <div class="ability-container">
          <div class="ability-group">
            <div class="ability-label">STR</div>
            <div class="ability-box">${trainerSTR}</div>
            <div class="modifier-box">${strModifier >= 0 ? '+' : ''}${strModifier}</div>
          </div>
          <div class="ability-group">
            <div class="ability-label">DEX</div>
            <div class="ability-box">${trainerDEX}</div>
            <div class="modifier-box">${dexModifier >= 0 ? '+' : ''}${dexModifier}</div>
          </div>
          <div class="ability-group">
            <div class="ability-label">CON</div>
            <div class="ability-box">${trainerCON}</div>
            <div class="modifier-box">${conModifier >= 0 ? '+' : ''}${conModifier}</div>
          </div>
          <div class="ability-group">
            <div class="ability-label">INT</div>
            <div class="ability-box">${trainerINT}</div>
            <div class="modifier-box">${intModifier >= 0 ? '+' : ''}${intModifier}</div>
          </div>
          <div class="ability-group">
            <div class="ability-label">WIS</div>
            <div class="ability-box">${trainerWIS}</div>
            <div class="modifier-box">${wisModifier >= 0 ? '+' : ''}${wisModifier}</div>
          </div>
          <div class="ability-group">
            <div class="ability-label">CHA</div>
            <div class="ability-box">${trainerCHA}</div>
            <div class="modifier-box">${chaModifier >= 0 ? '+' : ''}${chaModifier}</div>
          </div>
        </div>

        <!-- Skills Table -->
        <div class="skills-container">
          <h3>Skills</h3>
          <div class="skills-grid">
            ${(() => {
              const hasObservant = trainerData.feats.includes('Observant');
              return allSkills.map(skill => {
                const skillKey = skill.name.toLowerCase();
                const profBonus = parseInt(trainerProficiency) || 2;
                const isDouble = hasName(trainerData.expertise, skill.name);
                const isProficient = isDouble || skillsArray.some(s => s.toLowerCase().includes(skillKey));
                const badgeBonus = (badgeSkillBonuses['all'] || 0) + (badgeSkillBonuses[skillKey] || 0);
                const totalMod = skill.mod + badgeBonus + (isDouble ? 2 * profBonus : isProficient ? profBonus : 0);
                const totalModStr = totalMod >= 0 ? `+${totalMod}` : `${totalMod}`;
                const skillClass = isProficient ? 'unlocked' : '';
                const doubleProfClass = isDouble ? 'double-proficiency' : '';
                const isPassive = hasObservant && (skill.name === 'Perception' || skill.name === 'Investigation');
                const passiveClass = isPassive ? 'passive-bonus' : '';

                return `
                  <div class="skill-item ${skillClass} ${doubleProfClass} ${passiveClass}">
                    <div class="skill-name">${skill.name}</div>
                    <div class="skill-modifier">(${skill.stat} ${totalModStr})</div>
                  </div>
                `;
              }).join('');
            })()}
          </div>
        </div>
      </div>

      <!-- Popup Modals -->
      <div class="popup-overlay" id="inventoryPopup">
        <div class="popup-content">
          <button class="popup-close inventory-close" id="closeInventory">×</button>
          <div class="inventory-popup-content">
            <div class="inventory-sidebar">
              <h2 class="inventory-title">Inventory</h2>
              <div class="inventory-search-wrapper">
                <input type="text" id="inventorySearch" class="inventory-search-input" placeholder="Search items..." autocomplete="off">
              </div>
              <ul id="inventorySearchResults" class="inventory-search-results"></ul>
              <ul id="inventoryCategories" class="inventory-categories">
                <!-- Categories will be dynamically populated -->
              </ul>
            </div>
            <div class="inventory-main">
              <div class="item-info-card">
                ${itemHeadHtml('selectedItemName')}
                <div class="item-details">
                  <div class="detail-section">
                    <h4>Description</h4>
                    <p id="descriptionText">Choose an item from your inventory to view its details.</p>
                  </div>
                  <div class="detail-divider"></div>
                  <div class="detail-section">
                    <h4>Effect</h4>
                    <p id="effectText">Item effects will appear here.</p>
                  </div>
                </div>
                ${itemPictureHtml()}
              </div>
              <div class="inventory-actions">
                <div class="inventory-actions-row">
                  <button class="action-btn" id="addItemButton">
                    <span class="btn-icon">➕</span>
                    <span class="btn-text">Add</span>
                  </button>
                  <button class="action-btn" id="useItemButton" disabled>
                    <span class="btn-icon">🧪</span>
                    <span class="btn-text">Use</span>
                  </button>
                </div>
                <div class="inventory-actions-row">
                  <button class="action-btn" id="editItemButton" disabled>
                    <span class="btn-icon">✏️</span>
                    <span class="btn-text">Edit</span>
                  </button>
                  <button class="action-btn" id="removeItemButton" disabled>
                    <span class="btn-icon">🗑️</span>
                    <span class="btn-text">Remove</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Add Item Modal -->
      <div id="addItemModal" class="inventory-modal">
        <div class="inventory-modal-content">
          <div class="modal-header">
            <h2>Add Item to Inventory</h2>
          </div>
          <div class="modal-body">
            <div class="modal-tabs">
              <button class="modal-tab active" id="tabFromList">From List</button>
              <button class="modal-tab" id="tabCustomItem">Custom Item</button>
            </div>
            <div id="fromListSection">
              <div class="form-group">
                <label for="itemSearch">Search for Item</label>
                <input type="text" id="itemSearch" placeholder="Start typing to search..." autocomplete="off">
                <div id="autocompleteResults" class="autocomplete-dropdown"></div>
              </div>
              <div class="form-group">
                <label for="itemQuantity">Quantity</label>
                <input type="number" id="itemQuantity" value="1" min="1">
              </div>
            </div>
            <div id="customItemSection" style="display:none;">
              <div class="form-group">
                <label for="customItemName">Item Name</label>
                <input type="text" id="customItemName" placeholder="Enter item name...">
              </div>
              <div class="form-group">
                <label for="customItemDescription">Description</label>
                <textarea id="customItemDescription" placeholder="Enter item description..."></textarea>
              </div>
              <div class="form-group">
                <label for="customItemQuantity">Quantity</label>
                <input type="number" id="customItemQuantity" value="1" min="1">
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="action-btn primary" id="confirmAddItem">
              <span class="btn-icon">➕</span>
              <span class="btn-text">Add</span>
            </button>
            <button class="action-btn secondary" id="cancelAddItem">
              <span class="btn-icon">↩️</span>
              <span class="btn-text">Back</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Edit Item Modal -->
      <div id="editItemModal" class="inventory-modal">
        <div class="inventory-modal-content">
          <div class="modal-header">
            <h2>Edit Item Quantity</h2>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label>Item</label>
              <div class="item-preview" id="editingItemName">Item Name</div>
            </div>
            <div class="form-group">
              <label>Quantity</label>
              <div class="quantity-control">
                <button type="button" class="quantity-btn" id="decrementQty">−</button>
                <input type="number" id="editItemQuantity" class="quantity-input" value="1" min="0">
                <button type="button" class="quantity-btn" id="incrementQty">+</button>
              </div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="action-btn primary" id="confirmEditItem">
              <span class="btn-icon">💾</span>
              <span class="btn-text">Save</span>
            </button>
            <button class="action-btn secondary" id="cancelEditItem">
              <span class="btn-icon">↩️</span>
              <span class="btn-text">Back</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Remove Item Modal -->
      <div id="removeItemModal" class="inventory-modal">
        <div class="inventory-modal-content">
          <div class="modal-header">
            <h2>Remove Item</h2>
          </div>
          <div class="modal-body">
            <div class="confirmation-text">
              Are you sure you want to remove <strong id="itemToRemove">this item</strong> from your inventory?
            </div>
          </div>
          <div class="modal-actions">
            <button class="action-btn danger" id="confirmRemoveItem">
              <span class="btn-icon">✔️</span>
              <span class="btn-text">Yes</span>
            </button>
            <button class="action-btn secondary" id="cancelRemoveItem">
              <span class="btn-icon">✖️</span>
              <span class="btn-text">No</span>
            </button>
          </div>
        </div>
      </div>

      <!-- Use Item Modal -->
      <div id="useItemModal" class="inventory-modal">
        <div class="inventory-modal-content">
          <div class="modal-header">
            <h2>Use Item</h2>
          </div>
          <div class="modal-body">
            <div class="form-group">
              <label>Item</label>
              <div class="item-preview" id="useItemName">Item Name</div>
            </div>
            <div class="form-group">
              <label>Effect</label>
              <div class="item-preview" id="useItemEffect">Effect text</div>
            </div>
            <div class="form-group">
              <label>Target</label>
              <div class="custom-select" id="useItemTargetWrapper">
                <div class="custom-select-trigger" id="useItemTargetTrigger">Select target...</div>
                <div class="custom-select-options" id="useItemTargetOptions"></div>
                <input type="hidden" id="useItemTarget">
              </div>
            </div>
            <div class="form-group">
              <label id="useItemDiceLabel">Roll:</label>
              <input type="number" id="useItemDiceResult" min="1" placeholder="Enter dice roll result">
            </div>
            <div id="tpSection" style="display: none;">
              <div class="form-group">
                <label id="tpHeader" style="color: #2E7D32; font-weight: bold;">Tactician Points (0/0)</label>
              </div>
              <div class="form-group">
                <label>Spend TP:</label>
                <input type="number" id="tpSpendInput" min="0" max="0" value="0" placeholder="0">
              </div>
              <div class="form-group" id="tpBonusGroup" style="display: none;">
                <label id="tpBonusLabel">Roll 0d4:</label>
                <input type="number" id="tpBonusRollInput" min="1" placeholder="Enter TP bonus roll">
              </div>
            </div>
            <div class="form-group">
              <label>Total Healing</label>
              <div class="item-preview" id="useItemTotalHealing">—</div>
            </div>
          </div>
          <div class="modal-actions">
            <button class="action-btn primary" id="confirmUseItem">
              <span class="btn-icon">✔️</span>
              <span class="btn-text">Use</span>
            </button>
            <button class="action-btn secondary" id="cancelUseItem">
              <span class="btn-icon">↩️</span>
              <span class="btn-text">Back</span>
            </button>
          </div>
        </div>
      </div>

      <div class="popup-overlay" id="trainerBuffsPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Trainer Buffs</div>
            <button class="popup-close" id="closeTrainerBuffs">×</button>
          </div>
          <div class="popup-body" id="trainerBuffsContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="specializationPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Specialization</div>
            <button class="popup-close" id="closeSpecialization">×</button>
          </div>
          <div class="popup-body" id="specializationContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="trainerPathPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Trainer Path</div>
            <button class="popup-close" id="closeTrainerPath">×</button>
          </div>
          <div class="popup-body" id="trainerPathContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="affinityPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Affinity</div>
            <button class="popup-close" id="closeAffinity">×</button>
          </div>
          <div class="popup-body" id="affinityContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="affinitySelectionPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Select Affinity</div>
            <button class="popup-close" id="closeAffinitySelection">×</button>
          </div>
          <div class="popup-body">
            <div class="affinity-grid"></div>
            <div class="affinity-selection-effect-box">Select an affinity to see its effect.</div>
            <div class="popup-footer">
              <button id="chooseAffinityButton" class="popup-button" disabled>Choose Affinity</button>
            </div>
          </div>
        </div>
      </div>

      <div class="popup-overlay" id="specializationSelectionPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Select Specialization</div>
            <button class="popup-close" id="closeSpecializationSelection">×</button>
          </div>
          <div class="popup-body">
            <div class="specialization-grid"></div>
            <div class="specialization-selection-effect-box">Select a specialization to see its effect.</div>
            <div class="popup-footer">
              <button id="chooseSpecializationButton" class="popup-button" disabled>Choose Specialization</button>
            </div>
          </div>
        </div>
      </div>

      <div class="popup-overlay" id="trainerPathSelectionPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Select Trainer Path</div>
            <button class="popup-close" id="closeTrainerPathSelection">×</button>
          </div>
          <div class="popup-body">
            <div class="trainer-path-grid"></div>
            <div class="trainer-path-selection-effect-box">Select a trainer path to see its effect.</div>
            <div class="popup-footer">
              <button id="chooseTrainerPathButton" class="popup-button" disabled>Choose Trainer Path</button>
            </div>
          </div>
        </div>
      </div>

      <div class="popup-overlay" id="maxPotentialSelectionPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Choose Max Potential Boost</div>
            <button class="popup-close" id="closeMaxPotentialSelection">×</button>
          </div>
          <div class="popup-body">
            <p style="text-align: center; margin-bottom: 1.5rem; color: #666;">
              This is a permanent boost that will apply to all current and future Pokemon.
            </p>
            <div class="max-potential-grid">
              <div class="max-potential-item" data-stat="Speed">
                <div class="max-potential-stat-name">Speed</div>
                <div class="max-potential-stat-effect">+10 to all movement types</div>
              </div>
              <div class="max-potential-item" data-stat="STR">
                <div class="max-potential-stat-name">Strength</div>
                <div class="max-potential-stat-effect">+1 to STR</div>
              </div>
              <div class="max-potential-item" data-stat="DEX">
                <div class="max-potential-stat-name">Dexterity</div>
                <div class="max-potential-stat-effect">+1 to DEX</div>
              </div>
              <div class="max-potential-item" data-stat="CON">
                <div class="max-potential-stat-name">Constitution</div>
                <div class="max-potential-stat-effect">+1 to CON (also increases HP/VP)</div>
              </div>
            </div>
            <div class="popup-footer">
              <button id="confirmMaxPotentialButton" class="popup-button" disabled>Confirm Selection</button>
            </div>
          </div>
        </div>
      </div>


      <div class="popup-overlay" id="gearPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Gear</div>
            <button class="popup-close" id="closeGear">×</button>
          </div>
          <div class="popup-body" id="gearContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="featsPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Feats</div>
            <button class="popup-close" id="closeFeats">×</button>
          </div>
          <div class="popup-body" id="featsContent"></div>
        </div>
      </div>

      <div class="popup-overlay" id="moneyPopup">
        <div class="popup-content" style="max-width: min(90vw, 400px);">
          <div class="popup-header">
            <div class="popup-title">Money</div>
            <button class="popup-close" id="closeMoneyPopup">×</button>
          </div>
          <div class="popup-body">
            <div class="money-display-box">
              <span class="money-label">Current Balance:</span>
              <span class="money-amount" id="moneyPopupAmount">₽${trainerMoney}</span>
            </div>
            <div class="money-input-container">
              <button type="button" class="money-step" data-step="-1" aria-label="One less">−</button>
              <input type="number" id="moneyInput" class="money-input" placeholder="Enter amount" min="0">
              <button type="button" class="money-step" data-step="1" aria-label="One more">+</button>
            </div>
            <div class="money-buttons">
              <button class="money-btn money-btn-add" id="addMoneyBtn">+ Add</button>
              <button class="money-btn money-btn-remove" id="removeMoneyBtn">− Remove</button>
            </div>
          </div>
        </div>
      </div>

      <div class="popup-overlay" id="combatTrackerPopup">
        <div class="popup-content">
          <div class="popup-header">
            <div class="popup-title">Combat Tracker</div>
            <button class="popup-close" id="closeCombatTracker">×</button>
          </div>
          <div class="popup-body">
            <div class="combat-tracker-container">
              <div class="combat-stats-row">
                <div class="combat-stat-column">
                  <div class="combat-stat-label">HP</div>
                  <div class="combat-stat-value" id="combatCurrentHP">${currentHP} / ${trainerHP}</div>
                  <input type="number" class="combat-input" id="hpChangeInput" placeholder="HP Amount">
                </div>
                <div class="combat-stat-column">
                  <div class="combat-stat-label">VP</div>
                  <div class="combat-stat-value" id="combatCurrentVP">${currentVP} / ${trainerVP}</div>
                  <input type="number" class="combat-input" id="vpChangeInput" placeholder="VP Amount">
                </div>
              </div>
              <div class="combat-controls">
                <button class="combat-button add" id="addStats">
                  <span class="btn-icon">➕</span>
                  <span class="btn-text">Add</span>
                </button>
                <button class="combat-button remove" id="removeStats">
                  <span class="btn-icon">➖</span>
                  <span class="btn-text">Remove</span>
                </button>
                <button class="combat-button restore" id="fullRestore">
                  <span class="btn-icon">💖</span>
                  <span class="btn-text">Full Restore</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `;

  return html;
}

/** The trainer's name at the top made smaller until it fits between the buttons (the user's call, 2026-10-21: a long name
 * ran into the Pokédex): no word wider than its room, and two lines at most. Centred on the page while it fits there at
 * a fair size; a longer one is centred in the whole gap between the back button and the Pokédex instead. */
function fitTrainerName() {
  const h = document.querySelector('.trainer-info-page h1');
  if (!h) return;
  for (const k of ['fontSize', 'maxWidth', 'left']) h.style[k] = '';
  const full = parseFloat(getComputedStyle(h).fontSize);
  const page = h.offsetParent?.getBoundingClientRect();
  const right = Math.min(...['pokedexButton'].map(id => document.getElementById(id)?.getBoundingClientRect())
    .filter(r => r && r.width).map(r => r.left)) - 8;
  const back = document.getElementById('backButton')?.getBoundingClientRect();
  const left = back?.width ? back.right + 8 : page?.left + 8;
  const shrink = (floor) => {
    let size = full;
    h.style.fontSize = '';
    const fits = () => h.scrollWidth <= h.clientWidth + 1 && h.offsetHeight <= size * 1.05 * 2 + 2;
    while (size > floor && !fits()) { size -= 1; h.style.fontSize = `${size}px`; }
    return fits();
  };
  if (!page || !Number.isFinite(right)) { shrink(14); return; }
  // centred on the page, kept off the buttons
  const mid = page.left + page.width / 2;
  h.style.maxWidth = `${Math.max(60, Math.floor((right - mid) * 2))}px`;
  if (shrink(full * 0.7)) return;
  // too long for that: the whole gap
  h.style.left = `${(left + right) / 2 - page.left}px`;
  h.style.maxWidth = `${Math.max(60, Math.floor(right - left))}px`;
  shrink(13);
}
let _fitNameOnResize = false;

export function attachTrainerInfoListeners() {
  fitTrainerName();
  if (!_fitNameOnResize) { _fitNameOnResize = true; window.addEventListener('resize', fitTrainerName); }
  document.fonts?.ready.then(fitTrainerName);   // (measured again in the page's own font, once it's in)
  const trainerDataStr = sessionStorage.getItem('trainerData');
  const trainerData = trainerDataStr ? loadTrainer() : null;

  // Re-render in place when a live push (see live-updates.js) refreshes this
  // trainer's sessionStorage data -- e.g. Benjakronk handing over an item or
  // a Pokemon -- instead of requiring a trip back through continue-journey.
  if (trainerUpdateHandler) window.removeEventListener('app:trainer-updated', trainerUpdateHandler);
  trainerUpdateHandler = () => {
    const content = document.getElementById('content');
    // Only while this page is the one showing (the listener outlives it when the player moves on, e.g. to the Pokedex).
    if (!content || !document.getElementById('trainerImageButton')) return;
    content.innerHTML = renderTrainerInfo();
    attachTrainerInfoListeners();
  };
  window.addEventListener('app:trainer-updated', trainerUpdateHandler);

  // Helper function to open popup
  const openPopup = (popupId) => {
    document.getElementById(popupId)?.classList.add('active');
  };

  // Helper function to close popup
  const closePopup = (popupId) => {
    document.getElementById(popupId)?.classList.remove('active');
  };

  // Close popups when clicking overlay
  document.querySelectorAll('.popup-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.classList.remove('active');
      }
    });
  });

  // Back button
  document.getElementById('backButton')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('navigate', {
      detail: { route: 'trainer-card' }
    }));
  });

  document.getElementById('pokedexButton')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('navigate', {
      detail: { route: 'pokedex' }
    }));
  });

  // Trainer Image button (Edit Trainer)
  document.getElementById('trainerImageButton')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('navigate', {
      detail: { route: 'edit-trainer' }
    }));
  });

  // Helper function to refresh inventory display
  function refreshInventoryDisplay() {
    // Reload fresh trainer data from sessionStorage
    const freshTrainerDataStr = sessionStorage.getItem('trainerData');
    if (!freshTrainerDataStr) return;

    const freshTrainerData = loadTrainer();
    const itemsStr = sessionStorage.getItem('items');
    const categoriesContainer = document.getElementById('inventoryCategories');

    const customItemsList = freshTrainerData.customItems;

    if ((!freshTrainerData.inventory.length || !itemsStr) && customItemsList.length === 0) {
      categoriesContainer.innerHTML = '<li style="padding: 2rem; text-align: center; color: #999;">No items in inventory</li>';
      openPopup('inventoryPopup');
      return;
    }

    // Parse items data and group by type
    const itemsData = itemsStr ? JSON.parse(itemsStr) : [];

    const groupedItems = {};
    // Matched to the item list whatever its case or spaces; one the list doesn't have (renamed or removed there) still
    // shows, under Other, so it can be seen and taken out -- it was left out of the inventory altogether before. Each
    // keeps the name it has in the inventory, the one Edit / Remove / Use look it up by.
    const listKey = n => String(n || '').trim().toLowerCase();
    (itemsStr ? freshTrainerData.inventory : []).forEach(({ name: itemName, quantity }) => {
      const itemData = itemsData.find(i => listKey(i.name) === listKey(itemName));
      const type = itemData ? (itemData.category || 'Misc') : 'Other';
      if (!groupedItems[type]) {
        groupedItems[type] = [];
      }
      groupedItems[type].push(itemData ? {
        name: itemName,
        description: itemData.description || 'No description available',
        effect: itemData.effect || 'No effect description',
        quantity: quantity,
        fullData: itemData
      } : {
        name: itemName,
        description: 'This item isn\'t in the item list any more (renamed or removed there).',
        effect: 'No effect description',
        quantity: quantity,
        fullData: {}
      });
    });

    // Add custom items to their own section
    if (customItemsList.length > 0) {
      groupedItems['Custom Items'] = customItemsList.map(ci => ({
        name: ci.name,
        description: ci.description || 'No description available',
        effect: '',
        quantity: ci.quantity,
        fullData: { isCustom: true }
      }));
    }

    // Generate category list HTML
    let html = '';
    Object.keys(groupedItems).sort().forEach(type => {
      html += `
        <li>
          <div class="category-header" data-category="${type}">
            <span>${type}</span>
            <span class="arrow">▶</span>
          </div>
          <div class="item-list">
            ${groupedItems[type].map(item => `
              <div class="inventory-list-item" data-item='${JSON.stringify(item).replace(/'/g, "&#39;")}'>
                ${esc(item.name)} (x${item.quantity})<span class="inventory-held-by">${esc(heldByText(item.name, item.quantity))}</span>
              </div>
            `).join('')}
          </div>
        </li>
      `;
    });

    categoriesContainer.innerHTML = html;

    // Add category toggle listeners
    document.querySelectorAll('.category-header').forEach(header => {
      header.addEventListener('click', function() {
        const itemList = this.nextElementSibling;
        const isExpanded = itemList.classList.contains('expanded');

        // Close all categories
        document.querySelectorAll('.item-list').forEach(list => list.classList.remove('expanded'));
        document.querySelectorAll('.category-header').forEach(h => h.classList.remove('active'));

        // Open clicked category
        if (!isExpanded) {
          itemList.classList.add('expanded');
          this.classList.add('active');
        }
      });
    });

    // Add item selection listeners
    document.querySelectorAll('.inventory-list-item').forEach(itemElement => {
      itemElement.addEventListener('click', function() {
        // Remove previous selection
        document.querySelectorAll('.inventory-list-item').forEach(el => el.classList.remove('selected'));

        // Select current item
        this.classList.add('selected');
        selectedItemData = JSON.parse(this.dataset.item);
        if (selectedItemData.fullData && selectedItemData.fullData.isCustom) {
          selectedItemData.isCustom = true;
        }

        // Update info panel
        showItemHead(document.getElementById('selectedItemName'), selectedItemData);
        document.getElementById('descriptionText').textContent = selectedItemData.description;
        document.getElementById('effectText').textContent = selectedItemData.effect || 'Custom item — no effect.';

        // Enable edit/remove/use buttons
        document.getElementById('editItemButton').disabled = false;
        document.getElementById('removeItemButton').disabled = false;
        document.getElementById('useItemButton').disabled = !parseHealingEffect(selectedItemData.effect);
      });
    });

    // Re-select previously selected item if it still exists
    if (selectedItemData) {
      const previousName = selectedItemData.name;
      let matchingItem = null;

      document.querySelectorAll('.inventory-list-item').forEach(el => {
        try {
          const itemData = JSON.parse(el.dataset.item);
          if (itemData.name === previousName) {
            matchingItem = el;
          }
        } catch (e) {}
      });

      if (matchingItem) {
        // Expand the parent category
        const parentList = matchingItem.closest('.item-list');
        const parentHeader = parentList?.previousElementSibling;
        if (parentList) parentList.classList.add('expanded');
        if (parentHeader) parentHeader.classList.add('active');

        // Select the item
        matchingItem.classList.add('selected');
        selectedItemData = JSON.parse(matchingItem.dataset.item);
        if (selectedItemData.fullData && selectedItemData.fullData.isCustom) {
          selectedItemData.isCustom = true;
        }

        // Update info panel with fresh data
        showItemHead(document.getElementById('selectedItemName'), selectedItemData);
        document.getElementById('descriptionText').textContent = selectedItemData.description;
        document.getElementById('effectText').textContent = selectedItemData.effect || 'Custom item — no effect.';

        // Keep buttons enabled
        document.getElementById('editItemButton').disabled = false;
        document.getElementById('removeItemButton').disabled = false;
        document.getElementById('useItemButton').disabled = !parseHealingEffect(selectedItemData.effect);
      } else {
        // Item was removed, reset info panel
        selectedItemData = null;
        showItemHead(document.getElementById('selectedItemName'), null);
        document.getElementById('descriptionText').textContent = 'Choose an item from your inventory to view its details.';
        document.getElementById('effectText').textContent = 'Item effects will appear here.';
        document.getElementById('editItemButton').disabled = true;
        document.getElementById('removeItemButton').disabled = true;
        document.getElementById('useItemButton').disabled = true;
      }
    }

    // Build flat item list for search (all items across all categories)
    const allInventoryItems = Object.values(groupedItems).flat();

    function applyInventorySearch(query) {
      const searchResults = document.getElementById('inventorySearchResults');
      const categoriesContainer = document.getElementById('inventoryCategories');
      const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const q = normalize(query.trim());

      if (!q) {
        searchResults.classList.remove('active');
        categoriesContainer.style.display = '';
        return;
      }

      categoriesContainer.style.display = 'none';
      searchResults.classList.add('active');

      const matches = allInventoryItems.filter(item => normalize(item.name).includes(q));

      if (matches.length === 0) {
        searchResults.innerHTML = '<li class="inventory-search-no-results">No items found</li>';
        return;
      }

      searchResults.innerHTML = matches.map(item =>
        `<li class="inventory-list-item" data-item='${JSON.stringify(item).replace(/'/g, "&#39;")}'>${esc(item.name)} (x${item.quantity})<span class="inventory-held-by">${esc(heldByText(item.name, item.quantity))}</span></li>`
      ).join('');

      searchResults.querySelectorAll('.inventory-list-item').forEach(itemElement => {
        itemElement.addEventListener('click', function() {
          document.querySelectorAll('.inventory-list-item').forEach(el => el.classList.remove('selected'));
          this.classList.add('selected');
          selectedItemData = JSON.parse(this.dataset.item);
          if (selectedItemData.fullData && selectedItemData.fullData.isCustom) selectedItemData.isCustom = true;
          showItemHead(document.getElementById('selectedItemName'), selectedItemData);
          document.getElementById('descriptionText').textContent = selectedItemData.description;
          document.getElementById('effectText').textContent = selectedItemData.effect || 'Custom item — no effect.';
          document.getElementById('editItemButton').disabled = false;
          document.getElementById('removeItemButton').disabled = false;
          document.getElementById('useItemButton').disabled = !parseHealingEffect(selectedItemData.effect);
        });
      });
    }

    // Wire up search input (replace listener to avoid duplicates)
    const searchInput = document.getElementById('inventorySearch');
    const freshSearchInput = searchInput.cloneNode(true);
    searchInput.parentNode.replaceChild(freshSearchInput, searchInput);
    freshSearchInput.value = '';
    freshSearchInput.addEventListener('input', e => applyInventorySearch(e.target.value));
    applyInventorySearch('');

    openPopup('inventoryPopup');
  }

  // getMaxCharges: each buff's charges at a level (trainer-levels.js)

  // Helper function to create charge indicator dots
  function createChargeDots(currentCharges, maxCharges) {
    if (maxCharges === 0) return '';

    let dotsHTML = '<div class="charge-dots">';
    for (let i = 0; i < maxCharges; i++) {
      const filled = i < currentCharges;
      dotsHTML += `<span class="charge-dot ${filled ? 'filled' : 'empty'}"></span>`;
    }
    dotsHTML += '</div>';
    return dotsHTML;
  }

  // Helper function to use a buff (decrement charge)
  function useBuff(buffName, chargeKey) {
    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (!trainerDataRaw) {
      showError('Trainer data not found.');
      return;
    }

    const trainerData = loadTrainer();
    const currentCharges = parseInt(trainerData.charges[chargeKey], 10) || 0;

    if (currentCharges <= 0) {
      showError(`No charges remaining for ${buffName}`);
      return;
    }

    // Decrement charge
    trainerData.charges[chargeKey] = currentCharges - 1;

    // Update session storage IMMEDIATELY
    storeTrainer(trainerData);

    // Refresh the popup to show updated charges IMMEDIATELY
    showTrainerSkillsPopup();

    // Update database in background (non-blocking)
    TrainerAPI.update(trainerData).catch(error => {
      console.error('Error updating trainer data:', error);
      showError('Failed to save buff usage to database');
    });
  }

  // Helper function to show Trainer Buffs popup
  function showTrainerSkillsPopup() {
    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (!trainerDataRaw) {
      showError('Trainer data not found.');
      return;
    }

    const trainerData = loadTrainer();
    const trainerLevel = parseInt(trainerData.level, 10); // Trainer level

    // Get buff charges from trainer data
    const secondWindCharges = parseInt(trainerData.charges.secondWind, 10) || 0;
    const rapidOrdersCharges = parseInt(trainerData.charges.rapidOrders, 10) || 0;
    const unbreakableBondCharges = parseInt(trainerData.charges.unbreakableBond, 10) || 0;
    const elementalSynergyCharges = parseInt(trainerData.charges.elementalSynergy, 10) || 0;
    const masterTrainerCharges = parseInt(trainerData.charges.masterTrainer, 10) || 0;

    // Fetch skills and nationalities data from sessionStorage
    const skillsDataRaw = sessionStorage.getItem('skills');
    const nationalitiesDataRaw = sessionStorage.getItem('nationalities');

    if (!skillsDataRaw || !nationalitiesDataRaw) {
      showError('Skills or nationalities data not found.');
      return;
    }

    const skillsData = JSON.parse(skillsDataRaw);
    const nationalitiesData = JSON.parse(nationalitiesDataRaw);
    const nationality = nationalitiesData.find(n => n.nationality === trainerData.region);

    // Build the popup content
    let content = '';

    // Add nationality region buff first if it exists
    if (nationality) {
      content += `
        <div class="skill-item-container">
          <h3 class="skill-name-header">${nationality.regionBuff}</h3>
          <div class="skill-effect-box">${nationality.effect}</div>
        </div>
      `;
    }

    // Track skills by name to handle duplicates (higher level versions)
    const skillsByName = new Map();

    // Define the trainer buff skills with their charge data
    const trainerBuffs = [
      { name: 'Second Wind', charges: secondWindCharges, key: 'secondWind' },
      { name: 'Rapid Orders', charges: rapidOrdersCharges, key: 'rapidOrders' },
      { name: 'Unbreakable Bond', charges: unbreakableBondCharges, key: 'unbreakableBond' },
      { name: 'Elemental Synergy', charges: elementalSynergyCharges, key: 'elementalSynergy' },
      { name: 'Master Trainer', charges: masterTrainerCharges, key: 'masterTrainer' }
    ];

    // Loop through each skill and display them
    skillsData.forEach(skill => {
      const skillLevel = skill.level;
      const skillName = skill.name;
      let skillEffect;

      // Show the effect if the trainer's level is high enough, otherwise show lock message
      if (trainerLevel >= skillLevel) {
        skillEffect = skill.fullEffect; // Use full effect for unlocked skills
      } else {
        skillEffect = `Unlocks at level ${skillLevel}`;
      }

      // Check if we already have this skill name
      const existingSkill = skillsByName.get(skillName);

      if (existingSkill) {
        // If the current skill's level is higher and unlocked, update the existing skill's effect
        if (trainerLevel >= skillLevel && skillLevel > existingSkill.level) {
          skillsByName.set(skillName, { level: skillLevel, effect: skillEffect, isUnlocked: trainerLevel >= skillLevel });
        }
      } else {
        // Add new skill
        skillsByName.set(skillName, { level: skillLevel, effect: skillEffect, isUnlocked: trainerLevel >= skillLevel });
      }
    });

    // Build HTML for all skills (with charge tracking for trainer buffs)
    skillsByName.forEach((skillData, skillName) => {
      // Check if this skill is a trainer buff
      const buffData = trainerBuffs.find(b => b.name === skillName);

      if (buffData && skillData.isUnlocked) {
        const maxCharges = getMaxCharges(buffData.name, trainerLevel);
        const chargeDots = createChargeDots(buffData.charges, maxCharges);
        const useButtonDisabled = buffData.charges <= 0 ? 'disabled' : '';

        content += `
          <div class="skill-item-container">
            <div class="skill-header-row">
              <h3 class="skill-name-header">${skillName}</h3>
              ${chargeDots}
            </div>
            <div class="skill-effect-box">${skillData.effect}</div>
            <button class="use-buff-button" data-buff-name="${buffData.name}" data-buff-key="${buffData.key}" ${useButtonDisabled}>Use</button>
          </div>
        `;
      } else {
        content += `
          <div class="skill-item-container">
            <h3 class="skill-name-header">${skillName}</h3>
            <div class="skill-effect-box">${skillData.effect}</div>
          </div>
        `;
      }
    });

    // Set the content
    document.getElementById('trainerBuffsContent').innerHTML = content;

    // Add event listeners to Use buttons
    document.querySelectorAll('.use-buff-button').forEach(button => {
      button.addEventListener('click', () => {
        const buffName = button.dataset.buffName;
        useBuff(buffName, button.dataset.buffKey);
      });
    });

    // Open the popup
    openPopup('trainerBuffsPopup');
  }

  // Inventory button - calls the refresh function
  document.getElementById('inventoryButton')?.addEventListener('click', () => {
    refreshInventoryDisplay();
  });

  document.getElementById('closeInventory')?.addEventListener('click', () => closePopup('inventoryPopup'));

  // Add Item button - Opens add modal
  document.getElementById('addItemButton')?.addEventListener('click', function() {
    document.getElementById('addItemModal').style.display = 'block';
    // Reset to "From List" tab
    document.getElementById('fromListSection').style.display = 'block';
    document.getElementById('customItemSection').style.display = 'none';
    document.getElementById('tabFromList').classList.add('active');
    document.getElementById('tabCustomItem').classList.remove('active');
    document.getElementById('itemSearch').value = '';
    document.getElementById('itemQuantity').value = '1';
    document.getElementById('autocompleteResults').style.display = 'none';
    document.getElementById('customItemName').value = '';
    document.getElementById('customItemDescription').value = '';
    document.getElementById('customItemQuantity').value = '1';
    setupItemAutocomplete();
  });

  // Add Item modal tab switching
  document.getElementById('tabFromList')?.addEventListener('click', function() {
    this.classList.add('active');
    document.getElementById('tabCustomItem').classList.remove('active');
    document.getElementById('fromListSection').style.display = 'block';
    document.getElementById('customItemSection').style.display = 'none';
  });

  document.getElementById('tabCustomItem')?.addEventListener('click', function() {
    this.classList.add('active');
    document.getElementById('tabFromList').classList.remove('active');
    document.getElementById('fromListSection').style.display = 'none';
    document.getElementById('customItemSection').style.display = 'block';
  });

  // Edit Item button - Opens edit modal
  document.getElementById('editItemButton')?.addEventListener('click', function() {
    if (!selectedItemData) return;

    document.getElementById('editingItemName').textContent = `${selectedItemData.name} (x${selectedItemData.quantity})`;
    document.getElementById('editItemQuantity').value = selectedItemData.quantity;
    document.getElementById('editItemModal').style.display = 'block';
  });

  // Remove Item button - Opens remove confirmation modal
  document.getElementById('removeItemButton')?.addEventListener('click', function() {
    if (!selectedItemData) return;

    const allHeld = allHeldMessage(selectedItemData.name, selectedItemData.quantity);
    if (allHeld) {
      showCombatAlert(allHeld, { title: 'Held item' });
      return;
    }
    // Only the free ones go; what a Pokemon holds stays in the inventory
    const held = bagHolders(selectedItemData.name, selectedItemData.quantity);
    document.getElementById('itemToRemove').textContent = `${selectedItemData.name} (x${selectedItemData.quantity - held.length}`
      + (held.length ? `, not the one${held.length > 1 ? 's' : ''} held by ${held.join(', ')})` : ')');
    document.getElementById('removeItemModal').style.display = 'block';
  });

  // Parse healing effect text from item
  function parseHealingEffect(effectText) {
    if (!effectText) return null;
    const match = effectText.match(/[Rr]estores?\s+(\d+d\d+)\s*(?:\+\s*(\d+))?\s*(HP|VP)/);
    if (!match) return null;
    return {
      dice: match[1],
      flatBonus: match[2] ? parseInt(match[2], 10) : 0,
      stat: match[3]
    };
  }

  // Use Item button - Opens use modal
  document.getElementById('useItemButton')?.addEventListener('click', function() {
    if (!selectedItemData) return;

    const healing = parseHealingEffect(selectedItemData.effect);
    if (!healing) {
      showCombatAlert('This item cannot be used (no healing effect detected).', { title: 'Error' });
      return;
    }
    const allHeld = allHeldMessage(selectedItemData.name, selectedItemData.quantity);
    if (allHeld) {
      showCombatAlert(allHeld, { title: 'Held item' });
      return;
    }

    // Populate modal
    document.getElementById('useItemName').textContent = selectedItemData.name;
    document.getElementById('useItemEffect').textContent = selectedItemData.effect;
    document.getElementById('useItemDiceLabel').textContent = `Roll ${healing.dice}:`;
    document.getElementById('useItemDiceResult').value = '';
    document.getElementById('useItemTotalHealing').textContent = '—';

    // Build target list
    const targetHidden = document.getElementById('useItemTarget');
    const targetOptions = document.getElementById('useItemTargetOptions');
    const targetTrigger = document.getElementById('useItemTargetTrigger');
    const targetWrapper = document.getElementById('useItemTargetWrapper');
    targetOptions.innerHTML = '';
    targetHidden.value = '';
    targetTrigger.textContent = 'Select target...';
    targetWrapper.classList.remove('open');

    // TP section setup
    const tpSection = document.getElementById('tpSection');
    const tpHeader = document.getElementById('tpHeader');
    const tpSpendInput = document.getElementById('tpSpendInput');
    const tpBonusGroup = document.getElementById('tpBonusGroup');
    const tpBonusLabel = document.getElementById('tpBonusLabel');
    const tpBonusRollInput = document.getElementById('tpBonusRollInput');
    tpSection.style.display = 'none';
    tpSpendInput.value = '0';
    tpBonusRollInput.value = '';
    tpBonusGroup.style.display = 'none';

    const trainerDataForTP = loadTrainer();
    const isTactician = trainerDataForTP && trainerDataForTP.trainerPath === 'Tactician';
    const tacticianLevel = trainerDataForTP ? parseInt(trainerDataForTP.level, 10) || 1 : 1;
    const currentTP = trainerDataForTP ? parseInt(trainerDataForTP.tacticianPoints, 10) || 0 : 0;
    const maxTP = tacticianLevel;

    function updateTpSectionVisibility() {
      if (!isTactician || tacticianLevel < 3 || healing.stat !== 'HP') {
        tpSection.style.display = 'none';
        return;
      }
      const targetVal = targetHidden.value;
      if (!targetVal) { tpSection.style.display = 'none'; return; }
      try {
        const target = JSON.parse(targetVal);
        if (target.type !== 'pokemon') { tpSection.style.display = 'none'; return; }
      } catch(e) { tpSection.style.display = 'none'; return; }
      tpSection.style.display = 'block';
      tpHeader.textContent = `Tactician Points (${currentTP}/${maxTP})`;
      tpSpendInput.max = currentTP;
      tpSpendInput.value = '0';
      tpBonusGroup.style.display = 'none';
      tpBonusRollInput.value = '';
    }

    function addTargetOption(value, label) {
      const div = document.createElement('div');
      div.className = 'custom-select-option';
      div.dataset.value = value;
      div.textContent = label;
      div.addEventListener('click', function() {
        targetOptions.querySelectorAll('.custom-select-option').forEach(o => o.classList.remove('selected'));
        this.classList.add('selected');
        targetHidden.value = value;
        targetTrigger.textContent = label;
        targetWrapper.classList.remove('open');
        updateTpSectionVisibility();
      });
      targetOptions.appendChild(div);
      // Auto-select first option
      if (targetOptions.children.length === 1) {
        div.classList.add('selected');
        targetHidden.value = value;
        targetTrigger.textContent = label;
      }
    }

    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (trainerDataRaw) {
      const td = loadTrainer();
      const trainerCurrentHP = parseInt(currentHP(td));
      const trainerCurrentVP = parseInt(currentVP(td));
      const value = JSON.stringify({
        type: 'trainer',
        key: 'trainerData',
        currentHP: trainerCurrentHP,
        maxHP: parseInt(td.combat.maxHP),
        currentVP: trainerCurrentVP,
        maxVP: parseInt(td.combat.maxVP),
        name: td.name
      });
      const statLabel = healing.stat === 'HP'
        ? `${trainerCurrentHP}/${td.combat.maxHP} HP`
        : `${trainerCurrentVP}/${td.combat.maxVP} VP`;
      addTargetOption(value, `${td.name} (Trainer) — ${statLabel}`);
    }

    // Add active party Pokemon
    allCachedPokemon().forEach(pd => {
      if (pd.partySlot) {
        const currentHP = currentHPOf(pd);
        const currentVP = currentVPOf(pd);
        const displayName = pd.nickname || pd.name;
        const value = JSON.stringify({
          type: 'pokemon',
          key: pokemonKey(pd.name),
          speciesName: pd.name,
          currentHP: currentHP,
          maxHP: parseInt(pd.combat.maxHP),
          currentVP: currentVP,
          maxVP: parseInt(pd.combat.maxVP),
          name: displayName
        });
        const statLabel = healing.stat === 'HP'
          ? `${currentHP}/${pd.combat.maxHP} HP`
          : `${currentVP}/${pd.combat.maxVP} VP`;
        addTargetOption(value, `${displayName} — ${statLabel}`);
      }
    });

    // Toggle dropdown on trigger click
    targetTrigger.onclick = function() {
      targetWrapper.classList.toggle('open');
    };

    // Shared function to update total healing display
    function updateTotalHealing() {
      const diceVal = parseInt(document.getElementById('useItemDiceResult').value);
      const tpBonus = parseInt(tpBonusRollInput.value) || 0;
      const tpSpent = parseInt(tpSpendInput.value) || 0;
      const effectiveTpBonus = (tpSpent > 0 && tpSection.style.display !== 'none') ? tpBonus : 0;
      if (diceVal > 0) {
        const total = diceVal + healing.flatBonus + effectiveTpBonus;
        document.getElementById('useItemTotalHealing').textContent = `${total} ${healing.stat}`;
      } else {
        document.getElementById('useItemTotalHealing').textContent = '—';
      }
    }

    // Update total healing display when dice result changes
    const diceInput = document.getElementById('useItemDiceResult');
    diceInput.oninput = updateTotalHealing;

    // TP spend input handler
    tpSpendInput.oninput = function() {
      const spent = parseInt(this.value) || 0;
      if (spent > 0) {
        tpBonusGroup.style.display = 'block';
        tpBonusLabel.textContent = `Roll ${spent}d4:`;
        tpBonusRollInput.value = '';
      } else {
        tpBonusGroup.style.display = 'none';
        tpBonusRollInput.value = '';
      }
      updateTotalHealing();
    };

    // TP bonus roll input handler
    tpBonusRollInput.oninput = updateTotalHealing;

    // Show TP section after targets are built
    updateTpSectionVisibility();

    document.getElementById('useItemModal').style.display = 'block';
  });

  // Use Item Modal - Cancel button
  document.getElementById('cancelUseItem')?.addEventListener('click', function() {
    document.getElementById('useItemModal').style.display = 'none';
  });

  // Use Item Modal - Confirm button
  document.getElementById('confirmUseItem')?.addEventListener('click', async function() {
    if (!selectedItemData) return;

    const healing = parseHealingEffect(selectedItemData.effect);
    if (!healing) return;

    const diceResult = parseInt(document.getElementById('useItemDiceResult').value);
    if (!diceResult || diceResult < 1) {
      showCombatAlert('Please enter a valid dice roll result.', { title: 'Error' });
      return;
    }

    // Calculate TP bonus if applicable
    const tpSectionEl = document.getElementById('tpSection');
    const tpSpend = document.getElementById('tpSpendInput');
    const tpBonusRoll = document.getElementById('tpBonusRollInput');
    let tpSpent = 0;
    let tpBonusValue = 0;
    if (tpSectionEl && tpSectionEl.style.display !== 'none') {
      tpSpent = parseInt(tpSpend.value) || 0;
      if (tpSpent > 0) {
        tpBonusValue = parseInt(tpBonusRoll.value) || 0;
        if (tpBonusValue < 1) {
          showCombatAlert('Please enter a valid TP bonus roll result.', { title: 'Error' });
          return;
        }
      }
    }

    const totalHealing = diceResult + healing.flatBonus + tpBonusValue;
    const targetData = JSON.parse(document.getElementById('useItemTarget').value);

    const { TrainerAPI, PokemonAPI } = await import('../api.js');

    // Apply healing to target
    if (targetData.type === 'trainer') {
      const td = loadTrainer();
      if (healing.stat === 'HP') {
        const newHP = Math.min(targetData.currentHP + totalHealing, targetData.maxHP);
        td.current.hp = newHP;
      } else {
        const newVP = Math.min(targetData.currentVP + totalHealing, targetData.maxVP);
        td.current.vp = newVP;
      }

      // Decrement item quantity
      decrementItemQuantity(td, selectedItemData.name);
      storeTrainer(td);

      // Update database in background
      TrainerAPI.update(td).catch(error => {
        console.error('Failed to update trainer data:', error);
      });
      if (healing.stat === 'HP') {
        TrainerAPI.updateLiveStats(td.name, 'HP', td.current.hp).catch(error => {
          console.error('Failed to update trainer HP:', error);
        });
      } else {
        TrainerAPI.updateLiveStats(td.name, 'VP', td.current.vp).catch(error => {
          console.error('Failed to update trainer VP:', error);
        });
      }
    } else {
      // Pokemon target
      const pd = JSON.parse(sessionStorage.getItem(targetData.key));
      const td = loadTrainer();
      if (healing.stat === 'HP') {
        const newHP = Math.min(targetData.currentHP + totalHealing, targetData.maxHP);
        pd.current.hp = newHP;
      } else {
        const newVP = Math.min(targetData.currentVP + totalHealing, targetData.maxVP);
        pd.current.vp = newVP;
      }
      sessionStorage.setItem(targetData.key, JSON.stringify(pd));

      // Decrement item quantity from trainer inventory
      decrementItemQuantity(td, selectedItemData.name);

      // Decrement Tactician Points if spent
      if (tpSpent > 0) {
        const prevTP = parseInt(td.tacticianPoints, 10) || 0;
        td.tacticianPoints = Math.max(prevTP - tpSpent, 0);
      }

      storeTrainer(td);

      // Update database in background
      TrainerAPI.update(td).catch(error => {
        console.error('Failed to update inventory:', error);
      });
      if (healing.stat === 'HP') {
        PokemonAPI.updateLiveStats(td.name, targetData.speciesName, 'HP', pd.current.hp).catch(error => {
          console.error('Failed to update Pokemon HP:', error);
        });
      } else {
        PokemonAPI.updateLiveStats(td.name, targetData.speciesName, 'VP', pd.current.vp).catch(error => {
          console.error('Failed to update Pokemon VP:', error);
        });
      }
    }

    // Close modal and refresh
    document.getElementById('useItemModal').style.display = 'none';
    refreshInventoryDisplay();
  });

  // Helper to decrement item quantity in trainer data inventory string
  function decrementItemQuantity(td, itemName) {
    const custom = !td.inventory.some(i => i.name.toLowerCase() === itemName.toLowerCase());
    addItem(td, itemName, -1, { custom });
  }

  // Trainer Buffs button
  document.getElementById('trainerBuffsButton')?.addEventListener('click', () => {
    showTrainerSkillsPopup();
  });

  document.getElementById('closeTrainerBuffs')?.addEventListener('click', () => closePopup('trainerBuffsPopup'));

  // ============================================================================
  // INVENTORY MODAL HANDLERS
  // ============================================================================

  // Add Item Modal - Confirm button
  document.getElementById('confirmAddItem')?.addEventListener('click', function() {
    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (!trainerDataRaw) {
      showCombatAlert('Trainer data not found.', { title: 'Error' });
      return;
    }

    const trainerData = loadTrainer();
    const isCustomTab = document.getElementById('tabCustomItem').classList.contains('active');

    if (isCustomTab) {
      // --- Custom item path ---
      const customName = document.getElementById('customItemName').value.trim();
      const customDesc = document.getElementById('customItemDescription').value.trim();
      const customQty = parseInt(document.getElementById('customItemQuantity').value, 10);

      if (!customName || customQty < 1) {
        showCombatAlert('Please enter a valid item name and quantity.', { title: 'Error' });
        return;
      }

      addItem(trainerData, customName, customQty, { custom: true, description: customDesc });
      audioManager.playSfx('NewItem');
    } else {
      // --- Regular item path ---
      const selectedItemName = document.getElementById('itemSearch').value.trim();
      const quantity = parseInt(document.getElementById('itemQuantity').value, 10);

      if (!selectedItemName || quantity < 1) {
        showCombatAlert('Please select a valid item and quantity.', { title: 'Error' });
        return;
      }

      addItem(trainerData, selectedItemName, quantity);

      const allItems = JSON.parse(sessionStorage.getItem('items') || '[]');
      const itemData = allItems.find(i => i.name && i.name.toLowerCase() === selectedItemName.toLowerCase());
      const itemType = itemData ? itemData.category : '';
      if (itemType === 'Berries') {
        audioManager.playSfx('Berry');
      } else if (itemType === 'Badges, Seals & Sigils') {
        audioManager.playSfx('GymBadge');
      } else {
        audioManager.playSfx('NewItem');
      }
    }

    storeTrainer(trainerData);

    // Close modal and reset
    document.getElementById('addItemModal').style.display = 'none';
    document.getElementById('itemSearch').value = '';
    document.getElementById('itemQuantity').value = '1';
    document.getElementById('customItemName').value = '';
    document.getElementById('customItemDescription').value = '';
    document.getElementById('customItemQuantity').value = '1';

    refreshInventoryDisplay();

    import('../api.js').then(({ TrainerAPI }) => {
      TrainerAPI.update(trainerData).catch(error => {
        console.error('Failed to update inventory in database:', error);
      });
    });
  });

  // Add Item Modal - Cancel button
  document.getElementById('cancelAddItem')?.addEventListener('click', function() {
    document.getElementById('addItemModal').style.display = 'none';
  });

  // Edit Item Modal - Increment button
  document.getElementById('incrementQty')?.addEventListener('click', function() {
    const input = document.getElementById('editItemQuantity');
    const currentValue = parseInt(input.value) || 0;
    input.value = currentValue + 1;
  });

  // Edit Item Modal - Decrement button
  document.getElementById('decrementQty')?.addEventListener('click', function() {
    const input = document.getElementById('editItemQuantity');
    const currentValue = parseInt(input.value) || 0;
    if (currentValue > 0) {
      input.value = currentValue - 1;
    }
  });

  // Edit Item Modal - Confirm button
  document.getElementById('confirmEditItem')?.addEventListener('click', function() {
    const newQuantity = parseInt(document.getElementById('editItemQuantity').value, 10);

    if (isNaN(newQuantity) || newQuantity < 0) {
      showCombatAlert('Please enter a valid quantity (0 or greater).', { title: 'Error' });
      return;
    }
    // Never fewer than the ones Pokemon hold
    const held = bagHolders(selectedItemData.name, selectedItemData.quantity);
    if (newQuantity < held.length) {
      showCombatAlert(`${selectedItemData.name} can't go below ${held.length}: held by ${held.join(', ')}. Take it off in Edit Pokémon first.`, { title: 'Held item' });
      return;
    }

    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (!trainerDataRaw) {
      showCombatAlert('Trainer data not found.', { title: 'Error' });
      return;
    }

    const trainerData = loadTrainer();
    const custom = !!selectedItemData.isCustom;
    const entry = trainerData[custom ? 'customItems' : 'inventory'].find(i => i.name.toLowerCase() === selectedItemData.name.toLowerCase());
    if (!entry) return;
    addItem(trainerData, entry.name, newQuantity - (Number(entry.quantity) || 0), { custom });
    storeTrainer(trainerData);

    document.getElementById('editItemModal').style.display = 'none';
    refreshInventoryDisplay();

    import('../api.js').then(({ TrainerAPI }) => {
      TrainerAPI.update(trainerData).catch(error => {
        console.error('Failed to update inventory in database:', error);
      });
    });
  });

  // Edit Item Modal - Cancel button
  document.getElementById('cancelEditItem')?.addEventListener('click', function() {
    document.getElementById('editItemModal').style.display = 'none';
  });

  // Remove Item Modal - Confirm button
  document.getElementById('confirmRemoveItem')?.addEventListener('click', function() {
    const trainerDataRaw = sessionStorage.getItem('trainerData');
    if (!trainerDataRaw) {
      showCombatAlert('Trainer data not found.', { title: 'Error' });
      return;
    }

    const trainerData = loadTrainer();
    const custom = !!selectedItemData.isCustom;
    const entry = trainerData[custom ? 'customItems' : 'inventory'].find(i => i.name.toLowerCase() === selectedItemData.name.toLowerCase());
    if (!entry) return;
    addItem(trainerData, entry.name, -((Number(entry.quantity) || 0) - bagHolders(entry.name, entry.quantity).length), { custom });
    storeTrainer(trainerData);

    document.getElementById('removeItemModal').style.display = 'none';
    refreshInventoryDisplay();

    import('../api.js').then(({ TrainerAPI }) => {
      TrainerAPI.update(trainerData).catch(error => {
        console.error('Failed to update inventory in database:', error);
      });
    });
  });

  // Remove Item Modal - Cancel button
  document.getElementById('cancelRemoveItem')?.addEventListener('click', function() {
    document.getElementById('removeItemModal').style.display = 'none';
  });

  // Autocomplete Setup Function
  function setupItemAutocomplete() {
    const searchInput = document.getElementById('itemSearch');
    const resultsDiv = document.getElementById('autocompleteResults');

    if (!searchInput || !resultsDiv) return;

    // Remove existing listeners by cloning
    const newSearchInput = searchInput.cloneNode(true);
    searchInput.parentNode.replaceChild(newSearchInput, searchInput);

    // Get new reference
    const itemSearch = document.getElementById('itemSearch');
    const autocompleteResults = document.getElementById('autocompleteResults');

    // Add input listener
    itemSearch.addEventListener('input', function() {
      const searchValue = this.value.toLowerCase().trim();

      if (searchValue.length < 2) {
        autocompleteResults.style.display = 'none';
        autocompleteResults.innerHTML = '';
        return;
      }

      // Get items from sessionStorage
      const itemsDataRaw = sessionStorage.getItem('items');

      try {
        const itemsData = JSON.parse(itemsDataRaw);

        // Handle different data structures
        let itemsArray;
        if (Array.isArray(itemsData)) {
          itemsArray = itemsData;
        } else if (itemsData && itemsData.items && Array.isArray(itemsData.items)) {
          itemsArray = itemsData.items;
        } else if (itemsData && itemsData.status === 'success' && itemsData.items) {
          itemsArray = itemsData.items;
        } else {
          console.error('Items data is not in expected format:', itemsData);
          return;
        }

        // Filter matches with normalization
        const matches = itemsArray.filter(item => {
          if (item && item.name) {
            const normalizedItemName = item.name.toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "");
            const normalizedSearchValue = searchValue
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "");

            return normalizedItemName.includes(normalizedSearchValue);
          }
          return false;
        }).slice(0, 10); // Limit to 10 results

        // Clear previous results
        autocompleteResults.innerHTML = '';

        if (matches.length > 0) {
          matches.forEach(item => {
            const div = document.createElement('div');
            div.className = 'autocomplete-item';
            div.textContent = item.name;
            div.addEventListener('click', function() {
              itemSearch.value = item.name;
              autocompleteResults.style.display = 'none';
              autocompleteResults.innerHTML = '';
            });
            autocompleteResults.appendChild(div);
          });
          autocompleteResults.style.display = 'block';
        } else {
          autocompleteResults.style.display = 'none';
        }
      } catch (error) {
        console.error('Error parsing items data:', error);
      }
    });

    // Hide autocomplete when clicking outside -- remove any handler left over
    // from a previous time this modal was opened so they don't accumulate.
    if (setupItemAutocomplete._outsideClickHandler) {
      document.removeEventListener('click', setupItemAutocomplete._outsideClickHandler);
    }
    setupItemAutocomplete._outsideClickHandler = function(e) {
      if (!itemSearch.contains(e.target) && !autocompleteResults.contains(e.target)) {
        autocompleteResults.style.display = 'none';
      }
    };
    document.addEventListener('click', setupItemAutocomplete._outsideClickHandler);
  }

  // Specialization button - fixed to show 3 stages with effects
  document.getElementById('specializationButton')?.addEventListener('click', () => {
    // Read fresh data from sessionStorage each time
    const freshTrainerData = loadTrainer();
    if (!freshTrainerData) return;

    const trainerLevel = parseInt(freshTrainerData.level, 10) || 1;
    const specializationsStored = freshTrainerData.specializations;
    const specializationsDataStr = sessionStorage.getItem('specializations');
    const content = document.getElementById('specializationContent');

    const specializationStages = [
      { level: 2, index: 0, label: 'First Specialization' },
      { level: 10, index: 1, label: 'Second Specialization' },
      { level: 17, index: 2, label: 'Third Specialization' }
    ];

    let html = '';

    specializationStages.forEach(stage => {
      if (trainerLevel >= stage.level && specializationsStored.length > stage.index) {
        // Specialization is unlocked and chosen
        const specName = specializationsStored[stage.index];
        let effect = 'No effect found.';

        if (specializationsDataStr) {
          const specializationsData = JSON.parse(specializationsDataStr);
          const specData = specializationsData.find(s => s.name === specName);
          if (specData) {
            effect = specData.effect || 'No effect found.';
          }
        }

        html += `
          <div class="popup-item">
            <div class="popup-item-title">${specName}</div>
            <div class="popup-item-effect">${effect}</div>
          </div>
        `;
      } else if (trainerLevel >= stage.level) {
        // Unlocked but not chosen
        html += `
          <div class="popup-item">
            <div class="popup-item-title">${stage.label}</div>
            <div class="popup-item-effect">
              <button class="popup-button" onclick="showSpecializationSelection()">Select Specialization</button>
            </div>
          </div>
        `;
      } else {
        // Locked
        html += `
          <div class="popup-item popup-item-locked">
            <div class="popup-item-title">${stage.label}</div>
            <div class="popup-item-effect">Unlocks at level ${stage.level}</div>
          </div>
        `;
      }
    });

    content.innerHTML = html || '<p style="text-align: center; color: #999;">No specializations available.</p>';
    openPopup('specializationPopup');
  });

  document.getElementById('closeSpecialization')?.addEventListener('click', () => closePopup('specializationPopup'));

  // Trainer Path button - fixed to show 4 stages with effects
  document.getElementById('trainerPathButton')?.addEventListener('click', () => {
    // Read fresh data from sessionStorage each time
    const freshTrainerData = loadTrainer();
    if (!freshTrainerData) return;

    const trainerLevel = parseInt(freshTrainerData.level, 10) || 1;
    const trainerPathName = freshTrainerData.trainerPath || '';
    const trainerPathsDataStr = sessionStorage.getItem('trainerPaths');
    const content = document.getElementById('trainerPathContent');

    if (!trainerPathName || trainerPathName === 'None') {
      // Show selection UI
      if (trainerLevel >= 3) {
        showTrainerPathSelection();
      } else {
        content.innerHTML = '<p style="text-align: center; color: #999;">Trainer Path unlocks at level 3.</p>';
        openPopup('trainerPathPopup');
      }
      return;
    }

    let html = '';

    if (trainerPathsDataStr) {
      const trainerPathsData = JSON.parse(trainerPathsDataStr);
      const selectedPath = trainerPathsData.find(p => p.name === trainerPathName);

      if (selectedPath) {
        const pathStages = [
          { level: 3, data: selectedPath.level3 },
          { level: 5, data: selectedPath.level5 },
          { level: 9, data: selectedPath.level9 },
          { level: 15, data: selectedPath.level15 }
        ];

        pathStages.forEach(stage => {
          if (stage.data) {
            if (trainerLevel >= stage.level) {
              // Unlocked
              // Special handling for Ace Trainer Level 9 (Max Potential)
              if (trainerPathName === 'Ace Trainer' && stage.level === 9) {
                const maxPotential = freshTrainerData.maxPotential || '';
                const hasChosen = maxPotential && maxPotential !== '' && maxPotential !== 'undefined';

                html += `
                  <div class="popup-item">
                    <div class="popup-item-title">${stage.data.name}</div>
                    <div class="popup-item-effect">${stage.data.effect || 'No effect found.'}</div>
                    ${hasChosen
                      ? `<div style="margin-top: 1rem; padding: 0.8rem; background: rgba(76, 175, 80, 0.15); border-radius: 8px; border-left: 4px solid #4CAF50; text-align: center;">
                           <strong style="color: #2E7D32; font-size: 1.1em;">Selected Boost:</strong>
                           <span style="color: #1B5E20; font-weight: bold; font-size: 1.2em; margin-left: 0.5rem;">${maxPotential}</span>
                         </div>`
                      : `<div style="margin-top: 1rem; text-align: center;">
                           <button class="popup-button" id="chooseMaxPotentialButton"
                                   style="width: 100%; padding: 0.8rem 1.5rem; background: linear-gradient(135deg, #FFDE00 0%, #FFC700 100%);
                                          color: #333; border: 2px solid #FFD700; border-radius: 8px; font-size: 1rem;
                                          font-weight: bold; cursor: pointer; transition: all 0.3s; box-shadow: 0 4px 8px rgba(255, 222, 0, 0.3);">
                             Choose Stat Boost
                           </button>
                         </div>`
                    }
                  </div>
                `;
              } else if (trainerPathName === 'Tactician' && stage.level === 3) {
                // Special handling for Tactician Level 3 - show TP tracker
                const currentTP = parseInt(freshTrainerData.tacticianPoints, 10) || 0;
                const maxTP = parseInt(freshTrainerData.level, 10) || 1;
                let tpDotsHtml = '';
                for (let i = 0; i < maxTP; i++) {
                  tpDotsHtml += `<span style="display: inline-block; width: 14px; height: 14px; border-radius: 50%; margin: 0 3px; border: 2px solid #3d8b37; background: ${i < currentTP ? '#4CAF50' : 'transparent'};"></span>`;
                }
                html += `
                  <div class="popup-item">
                    <div class="popup-item-title">${stage.data.name}</div>
                    <div class="popup-item-effect">${stage.data.effect || 'No effect found.'}</div>
                    <div style="margin-top: 1rem; padding: 0.8rem; background: rgba(76, 175, 80, 0.15); border-radius: 8px; border-left: 4px solid #4CAF50; text-align: center;">
                      <strong style="color: #2E7D32; font-size: 1.1em;">Tactician Points: ${currentTP} / ${maxTP}</strong>
                      <div style="margin-top: 0.5rem;">${tpDotsHtml}</div>
                    </div>
                  </div>
                `;
              } else {
                html += `
                  <div class="popup-item">
                    <div class="popup-item-title">${stage.data.name}</div>
                    <div class="popup-item-effect">${stage.data.effect || 'No effect found.'}</div>
                  </div>
                `;
              }
            } else {
              // Locked
              html += `
                <div class="popup-item popup-item-locked">
                  <div class="popup-item-title">${stage.data.name}</div>
                  <div class="popup-item-effect">Unlocks at level ${stage.level}</div>
                </div>
              `;
            }
          }
        });
      } else {
        html = `<p style="text-align: center; color: #999;">Trainer path "${trainerPathName}" not found.</p>`;
      }
    } else {
      html = `
        <div class="popup-item">
          <div class="popup-item-title">${trainerPathName}</div>
          <div class="popup-item-effect">Path details not available</div>
        </div>
      `;
    }

    content.innerHTML = html || '<p style="text-align: center; color: #999;">No path stages available.</p>';
    openPopup('trainerPathPopup');

    // Add event listener for Choose Max Potential button (if it exists)
    const chooseMaxPotentialBtn = document.getElementById('chooseMaxPotentialButton');
    if (chooseMaxPotentialBtn) {
      chooseMaxPotentialBtn.addEventListener('click', () => {
        showMaxPotentialSelection();
      });
    }
  });

  document.getElementById('closeTrainerPath')?.addEventListener('click', () => closePopup('trainerPathPopup'));

  // Affinity button - shows base effect at level 2, improved effect at level 7
  document.getElementById('affinityButton')?.addEventListener('click', () => {
    // Read fresh data from sessionStorage each time
    const freshTrainerData = loadTrainer();
    if (!freshTrainerData) return;

    const trainerLevel = parseInt(freshTrainerData.level, 10) || 1;
    const affinitiesStored = freshTrainerData.affinities;
    const affinitiesDataStr = sessionStorage.getItem('affinities');
    const content = document.getElementById('affinityContent');

    let html = '';

    // Check if affinity is selected
    if (affinitiesStored.length >= 1) {
      const affName = affinitiesStored[0];

      if (affinitiesDataStr) {
        const affinitiesData = JSON.parse(affinitiesDataStr);
        const affData = affinitiesData.find(a => a.name === affName);

        if (affData) {
          // Level 2-6: Show base effect
          if (trainerLevel >= 2 && trainerLevel < 7) {
            html += `
              <div class="popup-item">
                <div class="popup-item-title">${affName}</div>
                <div class="popup-item-effect">${affData.effect || 'No effect found.'}</div>
              </div>
              <div class="popup-item popup-item-locked">
                <div class="popup-item-title">${affName} (Improved)</div>
                <div class="popup-item-effect">Unlocks at level 7</div>
              </div>
            `;
          }
          // Level 7+: Show both base and improved effects
          else if (trainerLevel >= 7) {
            html += `
              <div class="popup-item">
                <div class="popup-item-title">${affName}</div>
                <div class="popup-item-effect">${affData.effect || 'No effect found.'}</div>
              </div>
              <div class="popup-item">
                <div class="popup-item-title">${affName} (Improved)</div>
                <div class="popup-item-effect">${affData.improvedEffect || 'No improved effect found.'}</div>
              </div>
            `;
          }
          // Below level 2: Not yet unlocked
          else {
            html += `
              <div class="popup-item popup-item-locked">
                <div class="popup-item-title">Affinity</div>
                <div class="popup-item-effect">Unlocks at level 2</div>
              </div>
            `;
          }
        } else {
          html = `<p style="text-align: center; color: #999;">Affinity "${affName}" not found in data.</p>`;
        }
      } else {
        html = `<p style="text-align: center; color: #999;">Affinity data not loaded.</p>`;
      }
    }
    // No affinity selected yet
    else {
      if (trainerLevel >= 2) {
        html += `
          <div class="popup-item">
            <div class="popup-item-title">Affinity</div>
            <div class="popup-item-effect">
              <button class="popup-button" onclick="showAffinitySelection()">Select Affinity</button>
            </div>
          </div>
        `;
      } else {
        html += `
          <div class="popup-item popup-item-locked">
            <div class="popup-item-title">Affinity</div>
            <div class="popup-item-effect">Unlocks at level 2</div>
          </div>
        `;
      }
    }

    content.innerHTML = html || '<p style="text-align: center; color: #999;">No affinities available.</p>';
    openPopup('affinityPopup');
  });

  document.getElementById('closeAffinity')?.addEventListener('click', () => closePopup('affinityPopup'));
  document.getElementById('closeAffinitySelection')?.addEventListener('click', () => closePopup('affinitySelectionPopup'));
  document.getElementById('closeSpecializationSelection')?.addEventListener('click', () => closePopup('specializationSelectionPopup'));
  document.getElementById('closeTrainerPathSelection')?.addEventListener('click', () => closePopup('trainerPathSelectionPopup'));

  // Gear button
  document.getElementById('gearButton')?.addEventListener('click', () => {
    if (!trainerData) return;

    const gearList = trainerData.gear;
    const content = document.getElementById('gearContent');

    if (!gearList.length) {
      content.innerHTML = '<p style="text-align: center; color: #999;">No gear equipped.</p>';
      openPopup('gearPopup');
      return;
    }

    const itemsStr = sessionStorage.getItem('items');
    let html = '';

    if (itemsStr) {
      const itemsData = JSON.parse(itemsStr);
      gearList.forEach(gearName => {
        const itemData = itemsData.find(i => i.name === gearName);
        if (itemData) {
          html += `
            <div class="popup-item">
              <div class="popup-item-title">${itemData.name}</div>
              <div class="popup-item-effect">${itemData.effect || 'No effect description'}</div>
            </div>
          `;
        } else {
          html += `
            <div class="popup-item">
              <div class="popup-item-title">${esc(gearName)}</div>
            </div>
          `;
        }
      });
    } else {
      gearList.forEach(gearName => {
        html += `
          <div class="popup-item">
            <div class="popup-item-title">${esc(gearName)}</div>
          </div>
        `;
      });
    }

    content.innerHTML = html;
    openPopup('gearPopup');
  });

  document.getElementById('closeGear')?.addEventListener('click', () => closePopup('gearPopup'));

  // Feats button
  document.getElementById('featsButton')?.addEventListener('click', () => {
    if (!trainerData) return;

    const content = document.getElementById('featsContent');

    if (!trainerData.feats.length) {
      content.innerHTML = '<p style="text-align: center; color: #999;">No feats acquired.</p>';
      openPopup('featsPopup');
      return;
    }

    const featsList = featEntries(trainerData);
    const featsDataStr = sessionStorage.getItem('trainerFeats');
    const featsData = featsDataStr ? JSON.parse(featsDataStr) : [];
    let html = '';

    featsList.forEach(({ name, data }) => {
      const featData = featsData.find(f => f.name === name);
      const effect = featData ? (featData.effect || 'No effect description') : '';
      let extraHtml = '';

      // Show stored data for feats that have it (e.g. Linguist languages)
      if (name === 'Linguist' && data) {
        const languages = data.split('|').filter(l => l).join(', ');
        extraHtml = `<div class="popup-item-effect" style="margin-top:0.4rem; color: #888; font-style: italic;">Languages: ${esc(languages)}</div>`;
      }

      html += `
        <div class="popup-item">
          <div class="popup-item-title">${name}</div>
          ${effect ? `<div class="popup-item-effect">${effect}</div>` : ''}
          ${extraHtml}
        </div>
      `;
    });

    content.innerHTML = html;
    openPopup('featsPopup');
  });

  document.getElementById('closeFeats')?.addEventListener('click', () => closePopup('featsPopup'));

  // Money button
  document.getElementById('moneyButton')?.addEventListener('click', () => {
    if (!trainerData) return;
    const currentMoney = parseInt(trainerData.money, 10) || 0;
    document.getElementById('moneyPopupAmount').textContent = '₽' + currentMoney;
    document.getElementById('moneyInput').value = '';
    openPopup('moneyPopup');
  });

  document.getElementById('closeMoneyPopup')?.addEventListener('click', () => closePopup('moneyPopup'));

  // − / + beside the amount: a step of 1 each tap (never under 0); held down, it keeps stepping, faster the longer it's held
  document.querySelectorAll('#moneyPopup .money-step').forEach((btn) => {
    const input = document.getElementById('moneyInput');
    let timer = null;
    const step = () => {
      const next = Math.max(0, (parseInt(input.value, 10) || 0) + Number(btn.dataset.step));
      input.value = next > 0 ? next : ''; // down to nothing: the field's empty again
    };
    const stop = () => { clearTimeout(timer); timer = null; };
    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); // the field keeps its keyboard closed on a phone
      step();
      let delay = 400;
      const repeat = () => { step(); delay = Math.max(40, delay * 0.8); timer = setTimeout(repeat, delay); };
      timer = setTimeout(repeat, delay);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(type => btn.addEventListener(type, stop));
    btn.addEventListener('contextmenu', e => e.preventDefault()); // a long press on a phone
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); step(); } });
  });

  document.getElementById('addMoneyBtn')?.addEventListener('click', () => {
    const input = document.getElementById('moneyInput');
    const amount = parseInt(input.value, 10);
    if (isNaN(amount) || amount <= 0) return;

    const currentMoney = parseInt(trainerData.money, 10) || 0;
    const newMoney = currentMoney + amount;
    trainerData.money = newMoney;

    // Update displays
    document.getElementById('moneyPopupAmount').textContent = '₽' + newMoney;
    document.getElementById('moneyDisplay').textContent = '₽' + newMoney;

    // Save to sessionStorage immediately
    storeTrainer(trainerData);

    // Close popup
    closePopup('moneyPopup');

    // Write to database in background
    import('../api.js').then(({ TrainerAPI }) => {
      TrainerAPI.updateMoney(trainerData.name, newMoney).then(() => {
        console.log('Money saved to backend');
      }).catch(error => {
        console.error('Error saving money to backend:', error);
      });
    });
  });

  document.getElementById('removeMoneyBtn')?.addEventListener('click', () => {
    const input = document.getElementById('moneyInput');
    const amount = parseInt(input.value, 10);
    if (isNaN(amount) || amount <= 0) return;

    const currentMoney = parseInt(trainerData.money, 10) || 0;
    const newMoney = Math.max(0, currentMoney - amount);
    trainerData.money = newMoney;

    // Update displays
    document.getElementById('moneyPopupAmount').textContent = '₽' + newMoney;
    document.getElementById('moneyDisplay').textContent = '₽' + newMoney;

    // Save to sessionStorage immediately
    storeTrainer(trainerData);

    // Close popup
    closePopup('moneyPopup');

    // Write to database in background
    import('../api.js').then(({ TrainerAPI }) => {
      TrainerAPI.updateMoney(trainerData.name, newMoney).then(() => {
        console.log('Money saved to backend');
      }).catch(error => {
        console.error('Error saving money to backend:', error);
      });
    });
  });

  // HP/VP Combat Tracker buttons
  const openCombatTracker = () => {
    if (!trainerData) return;

    const currentHP = trainerData.current.hp !== null && trainerData.current.hp !== undefined && trainerData.current.hp !== ''
      ? parseInt(trainerData.current.hp, 10)
      : parseInt(trainerData.combat.maxHP, 10);

    const currentVP = trainerData.current.vp !== null && trainerData.current.vp !== undefined && trainerData.current.vp !== ''
      ? parseInt(trainerData.current.vp, 10)
      : parseInt(trainerData.combat.maxVP, 10);

    document.getElementById('combatCurrentHP').textContent = `${currentHP} / ${trainerData.combat.maxHP}`;
    document.getElementById('combatCurrentVP').textContent = `${currentVP} / ${trainerData.combat.maxVP}`;
    document.getElementById('hpChangeInput').value = '';
    document.getElementById('vpChangeInput').value = '';

    openPopup('combatTrackerPopup');
  };

  document.getElementById('currentHPButton')?.addEventListener('click', openCombatTracker);
  document.getElementById('currentVPButton')?.addEventListener('click', openCombatTracker);
  document.getElementById('closeCombatTracker')?.addEventListener('click', () => closePopup('combatTrackerPopup'));

  // Combined Add button - adds HP and/or VP
  document.getElementById('addStats')?.addEventListener('click', () => {
    const hpAmount = parseInt(document.getElementById('hpChangeInput').value, 10);
    const vpAmount = parseInt(document.getElementById('vpChangeInput').value, 10);

    let updated = false;

    // Add HP if amount provided
    if (!isNaN(hpAmount) && hpAmount > 0) {
      let currentHP = trainerData.current.hp !== null && trainerData.current.hp !== undefined && trainerData.current.hp !== ''
        ? parseInt(trainerData.current.hp, 10)
        : parseInt(trainerData.combat.maxHP, 10);

      const baseHP = parseInt(trainerData.combat.maxHP, 10);
      currentHP = Math.min(currentHP + hpAmount, baseHP);

      trainerData.current.hp = currentHP;
      updated = true;
    }

    // Add VP if amount provided
    if (!isNaN(vpAmount) && vpAmount > 0) {
      let currentVP = trainerData.current.vp !== null && trainerData.current.vp !== undefined && trainerData.current.vp !== ''
        ? parseInt(trainerData.current.vp, 10)
        : parseInt(trainerData.combat.maxVP, 10);

      const baseVP = parseInt(trainerData.combat.maxVP, 10);
      currentVP = Math.min(currentVP + vpAmount, baseVP);

      trainerData.current.vp = currentVP;
      updated = true;
    }

    if (updated) {
      storeTrainer(trainerData);
      window.location.reload();
    }
  });

  // Combined Remove button - removes HP and/or VP
  document.getElementById('removeStats')?.addEventListener('click', () => {
    const hpAmount = parseInt(document.getElementById('hpChangeInput').value, 10);
    const vpAmount = parseInt(document.getElementById('vpChangeInput').value, 10);

    let updated = false;
    let currentHP = trainerData.current.hp !== null && trainerData.current.hp !== undefined && trainerData.current.hp !== ''
      ? parseInt(trainerData.current.hp, 10)
      : parseInt(trainerData.combat.maxHP, 10);

    let currentVP = trainerData.current.vp !== null && trainerData.current.vp !== undefined && trainerData.current.vp !== ''
      ? parseInt(trainerData.current.vp, 10)
      : parseInt(trainerData.combat.maxVP, 10);

    // Remove HP if amount provided
    if (!isNaN(hpAmount) && hpAmount > 0) {
      currentHP -= hpAmount;
      updated = true;
    }

    // Remove VP if amount provided
    if (!isNaN(vpAmount) && vpAmount > 0) {
      currentVP -= vpAmount;

      // If VP goes negative, transfer to HP
      if (currentVP < 0) {
        currentHP += currentVP; // currentVP is negative, so this subtracts from HP
        currentVP = 0;
      }

      updated = true;
    }

    if (updated) {
      trainerData.current.hp = currentHP;
      trainerData.current.vp = currentVP;
      storeTrainer(trainerData);
      window.location.reload();
    }
  });

  // Full Restore button - fully heals HP and VP
  document.getElementById('fullRestore')?.addEventListener('click', async () => {
    if (await showCombatConfirm('Are you sure you want to fully restore HP and VP?')) {
      // Reset current HP to max HP
      trainerData.current.hp = trainerData.combat.maxHP;
      // Reset current VP to max VP
      trainerData.current.vp = trainerData.combat.maxVP;

      storeTrainer(trainerData);
      window.location.reload();
    }
  });

}

// ============================================================================
// AFFINITY SELECTION
// ============================================================================

// Make functions globally accessible for onclick handlers
window.showAffinitySelection = showAffinitySelection;
window.showSpecializationSelection = showSpecializationSelection;
window.showTrainerPathSelection = showTrainerPathSelection;

function showAffinitySelection() {
  const trainerData = loadTrainer();
  const affinitiesData = JSON.parse(sessionStorage.getItem('affinities') || '[]');
  const affinitiesStored = trainerData.affinities;

  const affinityGrid = document.querySelector('.affinity-grid');
  const affinityEffectBox = document.querySelector('.affinity-selection-effect-box');
  const chooseButton = document.getElementById('chooseAffinityButton');

  affinityGrid.innerHTML = '';
  affinityEffectBox.innerHTML = 'Select an affinity to see its effect.';
  chooseButton.disabled = true;

  // Create button for each affinity
  affinitiesData.forEach(affinity => {
    const button = document.createElement('div');
    button.className = 'affinity-item';
    button.textContent = affinity.name;
    button.onclick = () => selectAffinity(affinity);
    affinityGrid.appendChild(button);
  });

  // Show the popup using class-based approach
  document.getElementById('affinitySelectionPopup')?.classList.add('active');
  // Close the main affinity popup
  document.getElementById('affinityPopup')?.classList.remove('active');
}

function selectAffinity(affinity) {
  const trainerData = loadTrainer();
  const affinityEffectBox = document.querySelector('.affinity-selection-effect-box');
  const chooseButton = document.getElementById('chooseAffinityButton');
  const trainerLevel = parseInt(trainerData.level, 10) || 1;
  const affinitiesStored = trainerData.affinities;
  const firstAffinity = affinitiesStored[0] || null;

  let effectToShow = affinity.effect;

  // If level 7+ and selecting same affinity as first, show improved effect
  if (trainerLevel >= 7 && affinity.name === firstAffinity) {
    effectToShow = affinity.improvedEffect || affinity.effect;
  }

  // Remove selected class from all items
  document.querySelectorAll('.affinity-item').forEach(item => {
    item.classList.remove('selected');
  });

  // Add selected class to clicked item (find by text content)
  document.querySelectorAll('.affinity-item').forEach(item => {
    if (item.textContent === affinity.name) {
      item.classList.add('selected');
    }
  });

  // Update effect box
  affinityEffectBox.innerHTML = `<strong>${affinity.name}</strong><p>${effectToShow}</p>`;

  // Enable choose button
  chooseButton.disabled = false;
  chooseButton.onclick = () => saveAffinity(affinity);
}

async function saveAffinity(affinity) {
  if (!affinity) return;

  const trainerData = loadTrainer();
  const trainerName = trainerData.name;
  let affinitiesStored = trainerData.affinities;

  // A trainer only ever has ONE affinity, chosen once. At level 7 it just
  // upgrades in place (see the affinityButton display logic above) -- there
  // is no separate second affinity to pick or store.
  affinitiesStored = [affinity.name];

  const affinityString = affinitiesStored.join(', ');
  trainerData.affinities = affinitiesStored;

  // Update session storage immediately
  storeTrainer(trainerData);

  // Close selection popup immediately
  document.getElementById('affinitySelectionPopup')?.classList.remove('active');

  // Reopen affinity popup immediately to show the updated selection
  setTimeout(() => {
    document.getElementById('affinityButton')?.click();
  }, 100);

  // Save to backend silently in the background
  (async () => {
    try {
      const { TrainerAPI } = await import('../api.js');
      const response = await TrainerAPI.updateAffinity(trainerName, affinityString);
      if (response.status === 'success') {
        console.log('Affinity saved to backend successfully');
      } else {
        console.warn('Failed to save affinity to backend:', response.message);
      }
    } catch (error) {
      console.error('Error saving affinity to backend:', error);
    }
  })();
}

// ============================================================================
// SPECIALIZATION SELECTION
// ============================================================================

function showSpecializationSelection() {
  const trainerData = loadTrainer();
  const specializationsData = JSON.parse(sessionStorage.getItem('specializations') || '[]');

  const specializationGrid = document.querySelector('.specialization-grid');
  const specializationEffectBox = document.querySelector('.specialization-selection-effect-box');
  const chooseButton = document.getElementById('chooseSpecializationButton');

  specializationGrid.innerHTML = '';
  specializationEffectBox.innerHTML = 'Select a specialization to see its effect.';
  chooseButton.disabled = true;

  // Create button for each specialization
  specializationsData.forEach(spec => {
    const button = document.createElement('div');
    button.className = 'specialization-item';
    button.textContent = spec.name;
    button.onclick = () => selectSpecialization(spec);
    specializationGrid.appendChild(button);
  });

  // Show the popup using class-based approach
  document.getElementById('specializationSelectionPopup')?.classList.add('active');
  // Close the main specialization popup
  document.getElementById('specializationPopup')?.classList.remove('active');
}

function selectSpecialization(specialization) {
  const specializationEffectBox = document.querySelector('.specialization-selection-effect-box');
  const chooseButton = document.getElementById('chooseSpecializationButton');

  // Remove selected class from all items
  document.querySelectorAll('.specialization-item').forEach(item => {
    item.classList.remove('selected');
  });

  // Add selected class to clicked item (find by text content)
  document.querySelectorAll('.specialization-item').forEach(item => {
    if (item.textContent === specialization.name) {
      item.classList.add('selected');
    }
  });

  // Update effect box
  specializationEffectBox.replaceChildren();
  const specTitle = document.createElement('strong');
  specTitle.textContent = specialization.name;
  const specEffect = document.createElement('p');
  specEffect.textContent = specialization.effect || 'No effect description available.';
  specializationEffectBox.append(specTitle, specEffect);

  // Enable choose button
  chooseButton.disabled = false;
  chooseButton.onclick = () => saveSpecialization(specialization);
}

async function saveSpecialization(specialization) {
  if (!specialization) return;

  const trainerData = loadTrainer();
  const trainerName = trainerData.name;
  const before = trainerBefore(trainerData);

  // Added after the ones chosen before (a second one comes at level 10, a third at 17)
  const chosen = Array.isArray(trainerData.specializations) ? trainerData.specializations : [];
  if (chosen.includes(specialization.name)) return;
  trainerData.specializations = [...chosen, specialization.name];

  // Its bonus (an ability score +1 or a skill proficiency) is added at once -- with more than one to pick from, the
  // trainer picks (the user's call, 2026-12-16)
  document.getElementById('specializationSelectionPopup')?.classList.remove('active');
  const options = specializationOptions(trainerData, specialization);
  let option = options[0];
  if (options.length > 1) {
    const { showFeatChoiceModal } = await import('./edit-trainer.js');
    const value = await showFeatChoiceModal({
      title: specialization.name,
      description: 'Choose the bonus your specialization gives:',
      type: 'radio',
      options: options.map((o, i) => ({ value: String(i), label: o.label })),
    });
    option = options[parseInt(value, 10)] || options[0];
  }
  applySpecializationOption(trainerData, option);
  recalcTrainer(trainerData, before);

  // Update session storage immediately
  storeTrainer(trainerData);
  window.dispatchEvent(new CustomEvent('app:trainer-updated'));

  // Reopen specialization popup immediately to show the updated selection
  setTimeout(() => {
    document.getElementById('specializationButton')?.click();
  }, 100);
  if (option) showSuccess(`${specialization.name}: ${option.label}`);

  // Save to backend in the background: the whole trainer (the bonus changed its scores / skills), then the
  // specializations once more, which tells the other screens (the DM console) the trainer changed
  (async () => {
    try {
      await TrainerAPI.update(trainerData);
      const response = await TrainerAPI.updateSpecialization(trainerName, JSON.stringify(trainerData.specializations));
      if (response.status === 'success') {
        console.log('Specialization saved to backend successfully');
      } else {
        console.warn('Failed to save specialization to backend:', response.message);
      }
    } catch (error) {
      console.error('Error saving specialization to backend:', error);
      showError('Failed to save the specialization');
    }
  })();
}

// ============================================================================
// TRAINER PATH SELECTION
// ============================================================================

function showTrainerPathSelection() {
  const trainerPathsData = JSON.parse(sessionStorage.getItem('trainerPaths') || '[]');

  const trainerPathGrid = document.querySelector('.trainer-path-grid');
  const trainerPathEffectBox = document.querySelector('.trainer-path-selection-effect-box');
  const chooseButton = document.getElementById('chooseTrainerPathButton');

  trainerPathGrid.innerHTML = '';
  trainerPathEffectBox.innerHTML = 'Select a trainer path to see its effect.';
  chooseButton.disabled = true;

  // Create button for each trainer path
  trainerPathsData.forEach(path => {
    const button = document.createElement('div');
    button.className = 'trainer-path-item';
    button.textContent = path.name;
    button.onclick = () => selectTrainerPath(path);
    trainerPathGrid.appendChild(button);
  });

  // Show the popup using class-based approach
  document.getElementById('trainerPathSelectionPopup')?.classList.add('active');
  // Close the main trainer path popup
  document.getElementById('trainerPathPopup')?.classList.remove('active');
}

function selectTrainerPath(trainerPath) {
  const trainerPathEffectBox = document.querySelector('.trainer-path-selection-effect-box');
  const chooseButton = document.getElementById('chooseTrainerPathButton');

  // Remove selected class from all items
  document.querySelectorAll('.trainer-path-item').forEach(item => {
    item.classList.remove('selected');
  });

  // Add selected class to clicked item (find by text content)
  document.querySelectorAll('.trainer-path-item').forEach(item => {
    if (item.textContent === trainerPath.name) {
      item.classList.add('selected');
    }
  });

  // Build effect display from path stages
  let effectHtml = `<strong>${trainerPath.name}</strong>`;
  effectHtml += '<p>';
  if (trainerPath.level3?.name) effectHtml += `Level 3: ${trainerPath.level3.name}<br>`;
  if (trainerPath.level5?.name) effectHtml += `Level 5: ${trainerPath.level5.name}<br>`;
  if (trainerPath.level9?.name) effectHtml += `Level 9: ${trainerPath.level9.name}<br>`;
  if (trainerPath.level15?.name) effectHtml += `Level 15: ${trainerPath.level15.name}`;
  effectHtml += '</p>';

  // Update effect box
  trainerPathEffectBox.innerHTML = effectHtml;

  // Enable choose button
  chooseButton.disabled = false;
  chooseButton.onclick = () => saveTrainerPath(trainerPath);
}

async function saveTrainerPath(trainerPath) {
  if (!trainerPath) return;

  const trainerData = loadTrainer();
  const trainerName = trainerData.name;

  trainerData.trainerPath = trainerPath.name;

  // Ace Trainer: battle dice (1 + WIS modifier, from level 5) -- full from the start, like any buff just unlocked
  if (trainerPath.name === 'Ace Trainer' && (parseInt(trainerData.level, 10) || 1) >= 5) {
    const max = 1 + (parseInt(trainerData.modifiers?.wisdom, 10) || 0);
    trainerData.battleDice = { max, current: max };
  }

  // Initialize Tactician Points to trainer level
  if (trainerPath.name === 'Tactician') {
    trainerData.tacticianPoints = parseInt(trainerData.level, 10) || 1;
  }

  // Initialize Commander charges and loyalty bonus
  if (trainerPath.name === 'Commander') {
    trainerData.surgeCommand = { max: 1, current: 1 };
    const chaModifier = parseInt(trainerData.modifiers.charisma) || 0;
    const rallyMax = Math.max(1, 1 + chaModifier);
    trainerData.rallyCry = { max: rallyMax, current: rallyMax };  // Rally Cry

    // +1 loyalty to starter (first pokemon in session)
    const pokemonKeys = Object.keys(sessionStorage).filter(k => k.startsWith('pokemon_'));
    if (pokemonKeys.length > 0) {
      const starterKey = pokemonKeys[0];
      const starterData = JSON.parse(sessionStorage.getItem(starterKey));
      if (starterData) {
        const currentLoyalty = parseInt(starterData.loyalty, 10) || 0;
        starterData.loyalty = Math.min(currentLoyalty + 1, 10);
        sessionStorage.setItem(starterKey, JSON.stringify(starterData));
        // Persist starter loyalty in background
        import('../api.js').then(({ PokemonAPI }) => {
          PokemonAPI.update(starterData).catch(err =>
            console.error('Commander: starter loyalty save error:', err)
          );
        });
      }
    }
  }

  // Update session storage immediately
  storeTrainer(trainerData);

  // Close selection popup immediately
  document.getElementById('trainerPathSelectionPopup')?.classList.remove('active');

  // Reopen trainer path popup immediately to show the updated selection
  setTimeout(() => {
    document.getElementById('trainerPathButton')?.click();
  }, 100);

  // Save to backend silently in the background
  (async () => {
    try {
      const { TrainerAPI } = await import('../api.js');
      // Use full update to persist all trainer data including TP
      const response = await TrainerAPI.update(trainerData);
      if (response.status === 'success') {
        console.log('Trainer path saved to backend successfully');
      } else {
        console.warn('Failed to save trainer path to backend:', response.message);
      }
    } catch (error) {
      console.error('Error saving trainer path to backend:', error);
    }
  })();
}


// Show Max Potential Selection Popup
function showMaxPotentialSelection() {
  const maxPotentialGrid = document.querySelector('.max-potential-grid');
  const confirmButton = document.getElementById('confirmMaxPotentialButton');
  let selectedStat = null;

  // Remove selected class from all items
  document.querySelectorAll('.max-potential-item').forEach(item => {
    item.classList.remove('selected');
  });

  // Reset confirm button
  confirmButton.disabled = true;

  // Add click handlers to all stat items
  document.querySelectorAll('.max-potential-item').forEach(item => {
    item.addEventListener('click', () => {
      // Remove selected from all
      document.querySelectorAll('.max-potential-item').forEach(i => {
        i.classList.remove('selected');
      });

      // Add selected to clicked item
      item.classList.add('selected');
      selectedStat = item.dataset.stat;

      // Enable confirm button
      confirmButton.disabled = false;
    });
  });

  // Confirm button handler
  confirmButton.onclick = async () => {
    if (!selectedStat) return;

    // Close the selection popup
    document.getElementById('maxPotentialSelectionPopup')?.classList.remove('active');

    // Show loading message
    showSuccess('Applying Max Potential boost to all Pokemon...');

    // Apply the boost
    await applyMaxPotentialBoost(selectedStat);

    // Reopen trainer path popup to show updated selection
    setTimeout(() => {
      document.getElementById('trainerPathButton')?.click();
    }, 500);
  };

  // Close button handler
  document.getElementById('closeMaxPotentialSelection')?.addEventListener('click', () => {
    document.getElementById('maxPotentialSelectionPopup')?.classList.remove('active');
  });

  // Show the popup
  document.getElementById('trainerPathPopup')?.classList.remove('active');
  document.getElementById('maxPotentialSelectionPopup')?.classList.add('active');
}

// Apply Max Potential Boost to all Pokemon
async function applyMaxPotentialBoost(stat) {
  const trainerDataRaw = sessionStorage.getItem('trainerData');
  if (!trainerDataRaw) {
    showError('Trainer data not found.');
    return;
  }

  const trainerData = loadTrainer();
  const trainerName = trainerData.name;

  // Save the chosen stat in trainer data (index 46)
  trainerData.maxPotential = stat;
  storeTrainer(trainerData);

  // Get all Pokemon for this trainer
  const allPokemonKeys = Object.keys(sessionStorage).filter(key => key.startsWith('pokemon_'));
  const trainerPokemon = allPokemonKeys.filter(key => {
    const pokemonData = JSON.parse(sessionStorage.getItem(key));
    return pokemonData.trainer === trainerName; // Check if Pokemon belongs to this trainer
  });

  const { PokemonAPI } = await import('../api.js');

  // Apply boost to each Pokemon
  for (const pokemonKey of trainerPokemon) {
    const pokemonData = JSON.parse(sessionStorage.getItem(pokemonKey));

    if (stat === 'Speed') {
      // 10ft more on every speed it has (it used to edit the evolution text, the old row's cell 29, by mistake --
      // fixed with the Pokemon objects, 2026-10-18)
      pokemonData.movement = Object.fromEntries(Object.entries(pokemonData.movement || {})
        .map(([kind, ft]) => [kind, ft ? ft + 10 : ft]));
    } else if (stat === 'STR') {
      // Increase STR by 1
      const currentSTR = parseInt(pokemonData.stats.strength, 10) || 10;
      pokemonData.stats.strength = currentSTR + 1;
    } else if (stat === 'DEX') {
      // Increase DEX by 1
      const currentDEX = parseInt(pokemonData.stats.dexterity, 10) || 10;
      pokemonData.stats.dexterity = currentDEX + 1;
    } else if (stat === 'CON') {
      // Increase CON by 1 and recalculate HP/VP
      const currentCON = parseInt(pokemonData.stats.constitution, 10) || 10;
      const newCON = currentCON + 1;
      pokemonData.stats.constitution = newCON;

      // Recalculate modifier
      const oldModifier = Math.floor((currentCON - 10) / 2);
      const newModifier = Math.floor((newCON - 10) / 2);
      const modifierIncrease = newModifier - oldModifier;

      // Increase HP and VP by the modifier increase per level
      const pokemonLevel = parseInt(pokemonData.level, 10) || 1;
      const hpIncrease = modifierIncrease * pokemonLevel;
      const vpIncrease = modifierIncrease * pokemonLevel;

      // Current HP and VP first (none stored = at the max -- read before the max moves; `|| 0` made a full one
      // drop to just the increase)
      const currentHP = currentHPOf(pokemonData);
      const currentVP = currentVPOf(pokemonData);

      // Update max HP and VP
      const currentMaxHP = parseInt(pokemonData.combat.maxHP, 10) || 0;
      const currentMaxVP = parseInt(pokemonData.combat.maxVP, 10) || 0;
      pokemonData.combat.maxHP = currentMaxHP + hpIncrease;
      pokemonData.combat.maxVP = currentMaxVP + vpIncrease;

      // Also update current HP and VP
      pokemonData.current.hp = currentHP + hpIncrease;
      pokemonData.current.vp = currentVP + vpIncrease;
    }

    // Update in session storage
    sessionStorage.setItem(pokemonKey, JSON.stringify(pokemonData));

    // Update in database
    try {
      await PokemonAPI.update(pokemonData);
    } catch (error) {
      console.error(`Error updating Pokemon ${pokemonData.name}:`, error);
    }
  }

  // Update trainer data in database
  try {
    await TrainerAPI.update(trainerData);
    showSuccess(`Max Potential boost (${stat}) applied to all Pokemon!`);
  } catch (error) {
    console.error('Error updating trainer data:', error);
    showError('Failed to save Max Potential selection.');
  }
}
