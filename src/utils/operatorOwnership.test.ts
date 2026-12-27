import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { detectUnownedOperatorsFromLineups, detectUnownedOperatorsFromReport } from './operatorOwnership';
import { TacticalOperatorCard } from '../components/TacticalOperatorCard';

const IRENE_SLOT = {
  chess_id: 'chess_char_5_03_a',
  char_id: 'char_4009_irene',
  name: '艾丽妮',
  is_banned: false,
};

test('detects preset operators replaced by prototypes for the current seat only', () => {
  const lineups = {
    1: { squad: [IRENE_SLOT] },
    2: {
      squad: [
        IRENE_SLOT,
        // 未持有艾丽妮时，同一预设槽实际入场为其他干员。
        { ...IRENE_SLOT, char_id: 'char_508_aguard', name: 'Sharp' },
        // 同名助战仍保留原 char_id，不属于未拥有。
        { ...IRENE_SLOT, char_id: 'char_4009_irene', name: '艾丽妮', slot_type: 9 },
        // 已禁用优先按禁用处理。
        { ...IRENE_SLOT, char_id: 'char_293_thorns', name: '棘刺', is_banned: true },
        // 旧赛季复用棋位时可能映射到另一个常规预设；不能把目录差异当成原型补位。
        { ...IRENE_SLOT, char_id: 'char_293_thorns', name: '棘刺', is_banned: false },
        // DIY 槽没有预设干员映射，不能由替换关系反推未拥有。
        { chess_id: 'chess_char_5_diy1_a', char_id: 'char_4133_logos', name: '逻各斯', is_banned: false },
      ],
    },
  };

  assert.deepEqual(detectUnownedOperatorsFromLineups(lineups, 2), [{
    name: '艾丽妮',
    charId: 'char_4009_irene',
    substituteName: 'Sharp',
    substituteCharId: 'char_508_aguard',
    chessId: 'chess_char_5_03_a',
  }]);
  assert.deepEqual(detectUnownedOperatorsFromLineups(lineups, 1), []);
  assert.deepEqual(detectUnownedOperatorsFromLineups(lineups, null), []);
});

test('reads raw and normalized reports with the same slot evidence', () => {
  const normalized = {
    self: 1,
    lineups: {
      1: {
        squad: [{
          chessId: 'chess_char_5_03_a',
          charId: 'char_508_aguard',
          name: 'Sharp',
          isBanned: false,
        }],
      },
    },
  };
  assert.equal(detectUnownedOperatorsFromReport(normalized)[0]?.name, '艾丽妮');

  const raw = {
    capture: { self: 1 },
    lineups: {
      1: {
        squad: [{ ...IRENE_SLOT, char_id: 'char_508_aguard', name: 'Sharp' }],
      },
    },
  };
  assert.deepEqual(detectUnownedOperatorsFromReport(raw), [{
    name: '艾丽妮',
    charId: 'char_4009_irene',
    substituteName: 'Sharp',
    substituteCharId: 'char_508_aguard',
    chessId: 'chess_char_5_03_a',
  }]);
});

test('operator cards show the unowned badge and let an explicit ban take precedence', () => {
  const operator = { name: '艾丽妮', tier: 'V', role: '核心', note: '' };
  const unownedHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    operator, compId: 'test-comp', isUnowned: true, substitute: { name: 'Sharp', charId: 'char_508_aguard' },
  }));
  assert.match(unownedHtml, /ak-operator-card[^>]*is-unowned/);
  assert.match(unownedHtml, /data-unowned="true"/);
  assert.match(unownedHtml, /ak-unowned-badge[^>]*>未拥有</);
  assert.match(unownedHtml, /data-substitute="Sharp"/);
  assert.match(unownedHtml, /ak-substitute-badge[^>]*>原型·Sharp</);
  assert.doesNotMatch(unownedHtml, /本局已禁用/);

  const bannedHtml = renderToStaticMarkup(createElement(TacticalOperatorCard, {
    operator, compId: 'test-comp', isBanned: true, isUnowned: true,
  }));
  assert.match(bannedHtml, /ak-banned-badge[^>]*>禁</);
  assert.doesNotMatch(bannedHtml, /ak-unowned-badge|未拥有/);
});
