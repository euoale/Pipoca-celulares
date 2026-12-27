/*
 * Pipoca — versão celulares (página estática, futuro GitHub Pages)
 *
 * A partida é peer-to-peer: TODOS os celulares guardam o estado completo
 * e aplicam as mesmas ações, na mesma ordem (número de sequência da
 * partida). Não há anfitrião-autoridade: quem criou a sala é só o
 * primeiro jogador, e sair não derruba os outros. Os celulares trocam
 * mensagens criptografadas (AES-GCM) por um servidor MQTT público, que
 * só repassa texto cifrado. Convite único por código de 3 letras ou
 * QR Code. Na tela, cada um só vê a própria mão (dentro/fora da Panela)
 * e a formação ativa pública — ninguém vê quantas cartas o outro tem.
 *
 * Este arquivo contém: (1) motor do jogo puro, (2) convite/tópicos/
 * criptografia do relay + núcleo peer-to-peer, (3) interface do
 * navegador. As partes 1–2 também rodam em Node para os testes
 * (module.exports no fim da parte 2, sem DOM no require).
 *
 * Regras conferidas no manual (competitivo): número PAR de jogadores
 * (2, 4, 6, 8... até 20), 1 deck por par embaralhado separado, 8
 * Pipocas no Nível 1 + Panela sem estrela por pessoa. Hierarquia:
 * carta única < sequência de duas < sequência de três < par < trinca;
 * na mesma categoria, maior valor (sequência pelo maior número, sem
 * dar a volta). Opção Escalada ao criar a sala (regra da casa de
 * Alexandre, diferente do manual): quem abre a disputa começa
 * SEMPRE com uma carta só, de qualquer valor — exceção: se a
 * apresentação esvazia a Panela (são as últimas cartas de dentro),
 * pode abrir com a formação inteira e vencer a rodada na hora
 * (manual pág. 09/18). A resposta é
 * qualquer formação MAIS FORTE na hierarquia, sem trava de
 * quantidade — par (2 cartas iguais) supera sequência de três
 * (3 diferentes). Sem Escalada, a abertura pode ter qualquer
 * tamanho e a resposta também é qualquer formação mais forte. A trinca de 16 é insuperável
 * (nem outra trinca de 16 empata: a resposta precisa superar) —
 * o dono ganha a disputa e o próximo só pode passar. Formação
 * superada: o dono recolhe
 * e ESTOURA cada carta (sobe de nível; Nível 4 sai definitivamente).
 * Um passe encerra a disputa: quem passa traz uma carta de fora para
 * dentro NO MESMO NÍVEL, sem estourar/evoluir (manual pág. 08/18:
 * "Ela volta para dentro, no mesmo nível"; curinga N4 nunca volta;
 * sem carta elegível fora, aí sim estoura uma de dentro). Ficar sem Pipoca dentro ao apresentar vence a
 * rodada na hora: 1ª vitória põe a estrela na Panela, 2ª vence a
 * partida.
 */
(function (global) {
  'use strict';

  /* ---------------- Cartas: tabela de valores do deck ----------------
   * Cada Pipoca tem 4 níveis, dois por face (carta em pé, metade
   * ativa em cima): N1 frente 0° (valor único), N2 frente 180°
   * (outro valor único), N3 verso 0° (dois valores, declara um),
   * N4 verso 180° (curinga "?", declara qualquer 1–16).
   * DECK_TABLE[idx] = [n1, n2, [n3a, n3b]] — conferida nas imagens do
   * manual; N1, N2 e os dois valores do N3 são permutações de 1–16.
   * As imagens vêm de cards-data.js (global PIPOCA_CARTAS); o motor
   * não depende delas, só desta tabela. */
  var DECK_TABLE = [
    [1, 14, [3, 16]], [2, 16, [1, 15]], [3, 13, [4, 14]], [4, 15, [2, 13]],
    [5, 10, [7, 12]], [6, 12, [5, 11]], [7, 9, [8, 10]], [8, 11, [6, 9]],
    [9, 6, [11, 8]], [10, 8, [9, 7]], [11, 5, [12, 6]], [12, 7, [10, 5]],
    [13, 2, [15, 4]], [14, 4, [13, 3]], [15, 1, [16, 2]], [16, 3, [14, 1]]
  ];
  function cardValues(idx) {
    var t = DECK_TABLE[idx];
    return t ? { n1: t[0], n2: t[1], n3: [t[2][0], t[2][1]] } : null;
  }
  /* Valores que uma carta pode declarar no nível em que está.
     N1/N2: o impresso em pé. N3: um dos dois impressos. N4: 1–16. */
  function declaredOptions(card) {
    var v = cardValues(card.idx);
    if (!v) return [];
    if (card.nivel === 1) return [v.n1];
    if (card.nivel === 2) return [v.n2];
    if (card.nivel === 3) return [v.n3[0], v.n3[1]];
    var todos = [];
    for (var i = 1; i <= 16; i++) todos.push(i);
    return todos;
  }
  function validDeclared(card, valor) {
    return declaredOptions(card).indexOf(valor) !== -1;
  }
  /* Valor fixo da carta quando não há escolha (N1/N2); null no N3/N4. */
  function fixedValue(card) {
    var op = declaredOptions(card);
    return op.length === 1 ? op[0] : null;
  }

  /* ---------------- Formações e hierarquia ----------------
   * cat 1 carta única < 2 sequência de duas < 3 sequência de três <
   * 4 par < 5 trinca. Mesma categoria: maior valor ganha (sequência
   * pelo maior número; NÃO dá a volta — 16 é o maior, 15-16 vale,
   * 16-1 não é sequência). */
  var FORMACAO_NOMES = {
    1: 'carta única', 2: 'sequência de duas', 3: 'sequência de três',
    4: 'par', 5: 'trinca'
  };
  function classifyFormation(valores) {
    if (!Array.isArray(valores) || valores.length < 1 ||
        valores.length > 3) return null;
    for (var i = 0; i < valores.length; i++) {
      if (typeof valores[i] !== 'number' || valores[i] % 1 !== 0 ||
          valores[i] < 1 || valores[i] > 16) return null;
    }
    var s = valores.slice().sort(function (a, b) { return a - b; });
    var cat = null, valor = s[s.length - 1];
    if (s.length === 1) cat = 1;
    else if (s.length === 2) {
      if (s[0] === s[1]) cat = 4;
      else if (s[1] - s[0] === 1) cat = 2;
    } else {
      if (s[0] === s[1] && s[1] === s[2]) cat = 5;
      else if (s[1] - s[0] === 1 && s[2] - s[1] === 1) cat = 3;
    }
    if (!cat) return null;
    return { cat: cat, nome: FORMACAO_NOMES[cat], valor: valor,
      qtd: s.length, valores: s };
  }
  /* >0 se a supera b, 0 se empata na força, <0 se perde. */
  function compareFormation(a, b) {
    if (a.cat !== b.cat) return a.cat - b.cat;
    return a.valor - b.valor;
  }
  /* A formação nova pode entrar? Sem formação ativa é a ABERTURA da
     disputa: sem Escalada, qualquer formação válida serve; com
     Escalada (regra da casa), quem abre começa sempre com UMA carta
     só, de qualquer valor — é uma escalada, não se entra direto na
     potência máxima. Exceção: `esvaziaPanela` (a apresentação usa
     TODAS as cartas de dentro e vence a rodada na hora, manual
     pág. 09/18) abre com a formação inteira mesmo com Escalada —
     senão quem só tem curinga + 5 nunca conseguiria bater com o
     par de 5. Com formação ativa, a resposta precisa ser
     mais forte na hierarquia (única < seq2 < seq3 < par < trinca),
     sem trava de quantidade: par supera sequência de três mesmo
     com menos cartas. */
  function superaFormacao(nova, ativa, escalada, esvaziaPanela) {
    if (!nova) return false;
    if (!ativa) {
      return !escalada || nova.qtd === 1 || !!esvaziaPanela;
    }
    return compareFormation(nova, ativa) > 0;
  }
  /* A formação ativa é insuperável? Manual (págs. 4–6): a resposta
     precisa ser MAIS FORTE (empate não supera), valores vão de 1 a
     16 e a trinca é a categoria mais forte — logo a trinca de 16
     não tem resposta, nem outra trinca de 16. Basta testar a
     resposta mais forte de cada quantidade (1 carta: única de 16;
     2: par de 16; 3: trinca de 16); se nenhuma supera, nenhuma
     formação supera — a Escalada só restringe a abertura, não a
     resposta. É a única insuperável: carta única de 16 recebe
     sequência/par/trinca, sequência de três 14–15–16 recebe par
     ou trinca, par de 16 recebe trinca, trinca de 15 recebe
     trinca de 16. */
  function formacaoInsuperavel(ativa, escalada) {
    if (!ativa) return false;
    var quantidades = [1, 2, 3];
    var maisForte = {
      1: classifyFormation([16]),
      2: classifyFormation([16, 16]),
      3: classifyFormation([16, 16, 16])
    };
    return !quantidades.some(function (q) {
      return superaFormacao(maisForte[q], ativa, escalada);
    });
  }

  /* ---------------- Cor de cada jogador ----------------
   * Nunca duas pessoas com a mesma cor; escolher a cor de outra pessoa
   * troca as cores entre os dois. Como a sala vai até 20 jogadores, a
   * paleta tem 20 cores bem distintas. O nome aparece na cor escolhida
   * (variante clareada `texto`, legível no fundo escuro); a bolinha
   * usa a cor pura (`hex`). */
  var PLAYER_COLORS = [
    { id: 'preto', name: 'Preto', hex: '#141414' },
    { id: 'vermelho', name: 'Vermelho', hex: '#e5392e' },
    { id: 'azul', name: 'Azul', hex: '#1e88e5' },
    { id: 'amarelo', name: 'Amarelo', hex: '#f5c400' },
    { id: 'verde', name: 'Verde', hex: '#1faa59' },
    { id: 'roxo', name: 'Roxo', hex: '#8e44ec' },
    { id: 'laranja', name: 'Laranja', hex: '#f07d12' },
    { id: 'rosa', name: 'Rosa', hex: '#ec2f8f' },
    { id: 'turquesa', name: 'Turquesa', hex: '#00a8a8' },
    { id: 'marrom', name: 'Marrom', hex: '#8d5a2b' },
    { id: 'cinza', name: 'Cinza', hex: '#7d8a96' },
    { id: 'lima', name: 'Lima', hex: '#7ac70c' },
    { id: 'magenta', name: 'Magenta', hex: '#c218c2' },
    { id: 'azul-marinho', name: 'Azul-marinho', hex: '#2743a6' },
    { id: 'coral', name: 'Coral', hex: '#ff6f61' },
    { id: 'verde-escuro', name: 'Verde-escuro', hex: '#0e6e4e' },
    { id: 'vinho', name: 'Vinho', hex: '#8e2447' },
    { id: 'dourado', name: 'Dourado', hex: '#c9930a' },
    { id: 'lilas', name: 'Lilás', hex: '#a678d8' },
    { id: 'ciano', name: 'Ciano', hex: '#17b6e0' }
  ];
  function clarear(hex, fracao) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function mix(c) { return Math.round(c + (255 - c) * fracao); }
    function dois(c) { return ('0' + c.toString(16)).slice(-2); }
    return '#' + dois(mix(r)) + dois(mix(g)) + dois(mix(b));
  }
  function escurecer(hex, fracao) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    function mix(c) { return Math.round(c * (1 - fracao)); }
    function dois(c) { return ('0' + c.toString(16)).slice(-2); }
    return '#' + dois(mix(r)) + dois(mix(g)) + dois(mix(b));
  }
  /* texto: variante legível do nome — clareada no fundo escuro,
     escurecida no fundo claro (amarelo/lima/ciano somem no creme) */
  function playerColorInfo(id, claro) {
    for (var i = 0; i < PLAYER_COLORS.length; i++) {
      if (PLAYER_COLORS[i].id === id) {
        var c = PLAYER_COLORS[i];
        return { id: c.id, name: c.name, hex: c.hex,
          texto: claro
            ? (c.id === 'preto' ? '#141414' : escurecer(c.hex, 0.5))
            : (c.id === 'preto' ? '#f2f2f2' : clarear(c.hex, 0.38)) };
      }
    }
    /* cor desconhecida (ex.: de uma versão futura): reserva azul */
    return playerColorInfo('azul', claro);
  }
  function corValida(id) {
    return PLAYER_COLORS.some(function (c) { return c.id === id; });
  }
  /* Primeira cor livre para quem não tem padrão nem escolha: azul
     primeiro, depois a ordem da paleta. */
  function primeiraCorLivre(used) {
    var ordem = ['azul'].concat(PLAYER_COLORS.map(function (c) {
      return c.id;
    }).filter(function (id) { return id !== 'azul'; }));
    for (var i = 0; i < ordem.length; i++) {
      if (!used[ordem[i]]) return ordem[i];
    }
    return 'azul';
  }
  /* Cores já definidas pelo Alexandre para a turma dele. */
  var DEFAULT_PLAYER_COLORS = {
    'luciane': 'rosa', 'eduardo': 'laranja',
    'alexandre': 'azul', 'joao paulo': 'verde'
  };
  function normalizePlayerName(name) {
    var n = String(name || '').trim().toLowerCase();
    if (n.normalize) n = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    return n;
  }
  /* Mapa id -> cor válida e única para todos, sem mexer no estado. */
  function assignedPlayerColors(state) {
    var used = {}, result = {};
    state.players.forEach(function (p) {
      if (corValida(p.color) && !used[p.color]) {
        result[p.id] = p.color; used[p.color] = true;
      }
    });
    state.players.forEach(function (p) {
      if (result[p.id]) return;
      var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(p.name)];
      var color = (padrao && !used[padrao]) ? padrao
        : primeiraCorLivre(used);
      result[p.id] = color;
      used[result[p.id]] = true;
    });
    return result;
  }
  function ensurePlayerColors(state) {
    var map = assignedPlayerColors(state);
    state.players.forEach(function (p) { p.color = map[p.id]; });
    return state;
  }
  /* Cor de quem está entrando: a escolhida vale se estiver livre;
     senão o padrão do nome (se livre) ou a primeira livre — nunca
     rouba de quem já está na sala. */
  function pickPlayerColor(state, name, wanted) {
    var used = {};
    var map = assignedPlayerColors(state);
    Object.keys(map).forEach(function (id) { used[map[id]] = true; });
    if (corValida(wanted) && !used[wanted]) return wanted;
    var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(name)];
    if (padrao && !used[padrao]) return padrao;
    return primeiraCorLivre(used);
  }

  /* ---------------- RNG com estado (persiste junto da partida) ------
   * xoshiro128** com a semente de 16 bytes guardada no estado
   * replicado (rngState + rngExtra): distribuição e sorteio saem
   * iguais em todos os aparelhos, sem anfitrião decidindo. */
  function rotl32(x, k) { return ((x << k) | (x >>> (32 - k))) >>> 0; }
  function expandirSemente(seed) {
    var z = seed >>> 0, palavras = [];
    for (var i = 0; i < 4; i++) {
      z = (z + 0x9E3779B9) >>> 0;
      var t = z;
      t = Math.imul(t ^ (t >>> 16), 0x21F0AAAD);
      t = Math.imul(t ^ (t >>> 15), 0x735A2D97);
      palavras.push((t ^ (t >>> 15)) >>> 0);
    }
    if (!palavras[0] && !palavras[1] && !palavras[2] && !palavras[3]) {
      palavras[0] = 0x9E3779B9; // xoshiro não pode ficar todo zero
    }
    return palavras;
  }
  function palavrasRng(state) {
    var e = state.rngExtra;
    if (!Array.isArray(e) || e.length !== 3 ||
        e.some(function (w) { return typeof w !== 'number'; })) {
      var p = expandirSemente(
        typeof state.rngState === 'number' ? state.rngState : 0);
      state.rngState = p[0];
      state.rngExtra = [p[1], p[2], p[3]];
    }
    return [state.rngState >>> 0, state.rngExtra[0] >>> 0,
      state.rngExtra[1] >>> 0, state.rngExtra[2] >>> 0];
  }
  function rand(state) {
    var s = palavrasRng(state);
    var resultado = Math.imul(rotl32(Math.imul(s[1], 5), 7), 9) >>> 0;
    var t = (s[1] << 9) >>> 0;
    s[2] = (s[2] ^ s[0]) >>> 0;
    s[3] = (s[3] ^ s[1]) >>> 0;
    s[1] = (s[1] ^ s[2]) >>> 0;
    s[0] = (s[0] ^ s[3]) >>> 0;
    s[2] = (s[2] ^ t) >>> 0;
    s[3] = rotl32(s[3], 11);
    state.rngState = s[0];
    state.rngExtra = [s[1], s[2], s[3]];
    return resultado / 4294967296;
  }
  function shuffle(state, arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(rand(state) * (i + 1));
      var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  /* ------------- Estado e motor (roda igual em todos os celulares) --
   * Carta na mão: {uid, deck, idx, nivel}. uid é único na partida
   * ('d<par>c<idx>'): com 4+ há decks repetidos e o mesmo idx existe
   * em decks diferentes, mas cartas nunca mudam de dono nem de deck.
   * Cada jogador guarda dentro/fora/saiu (saiu = estourou no N4 e
   * saiu definitivamente, nunca volta). A formação ativa guarda as
   * cartas apresentadas (fora da mão do dono enquanto estão na mesa)
   * com os valores declarados. */
  var MAX_JOGADORES = 20;
  function novoJogador(id, name, color) {
    return { id: id, name: name, color: color,
      star: false, wins: 0, dentro: [], fora: [], saiu: [] };
  }
  function createGame(creatorName, seed, creatorId, creatorColor,
      escalada) {
    var palavras = Array.isArray(seed) && seed.length === 4
      ? seed.map(function (w) { return w >>> 0; })
      : expandirSemente(typeof seed === 'number' ? seed
          : (global.crypto && global.crypto.getRandomValues
              ? randomBytes(4).reduce(function (a, b) {
                  return ((a << 8) | b) >>> 0;
                }, 0)
              : Date.now()));
    if (!palavras[0] && !palavras[1] && !palavras[2] && !palavras[3]) {
      palavras = expandirSemente(0x9E3779B9);
    }
    return {
      version: 1,
      phase: 'lobby', // lobby | playing | roundEnd | matchEnd
      players: [novoJogador(creatorId || 'p1', creatorName,
        pickPlayerColor({ players: [] }, creatorName, creatorColor))],
      seq: 0, // nº da última ação replicada aplicada
      escalada: !!escalada, // opção fixa da partida, escolhida ao criar
      round: 1,
      starterIdx: 0, // quem abre a rodada (sorteio na 1ª, gira depois)
      currentIdx: 0, // de quem é a vez
      active: null, // {playerId, cards, declared, cat, nome, valor, qtd, insuperavel}
      sorteio: null, // {round, starterId} da 1ª rodada, p/ avisar todos
      roundWinnerId: null,
      matchWinnerId: null,
      lastEvent: null, // última coisa que aconteceu (animação/avisos)
      rngState: palavras[0], rngExtra: [palavras[1], palavras[2], palavras[3]]
    };
  }
  function findPlayer(state, id) {
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].id === id) return state.players[i];
    }
    return null;
  }
  function playerIndex(state, id) {
    for (var i = 0; i < state.players.length; i++) {
      if (state.players[i].id === id) return i;
    }
    return -1;
  }
  function currentPlayer(state) {
    return state.players[state.currentIdx] || null;
  }
  /* Começar só com número par, 2 ou mais (até 20). Ímpar na sala
     aguarda: "precisa ser número par pra começar". */
  function canStart(state) {
    var n = state.players.length;
    return state.phase === 'lobby' && n >= 2 && n <= MAX_JOGADORES &&
      n % 2 === 0;
  }
  /* Distribui a rodada: 1 deck por par, embaralhado separado (decks
     nunca se misturam), 8 Pipocas N1 para cada um, Panela separadora
     (estrela mantida entre rodadas). Quem abre: sorteio na 1ª rodada
     (informado a todos), nas seguintes o starter gira para o próximo
     na ordem. */
  function dealRound(state, comSorteio) {
    var n = state.players.length;
    for (var par = 0; par < n / 2; par++) {
      var idxs = [];
      for (var i = 0; i < 16; i++) idxs.push(i);
      shuffle(state, idxs);
      [0, 1].forEach(function (lado) {
        var p = state.players[par * 2 + lado];
        p.dentro = idxs.slice(lado * 8, lado * 8 + 8).map(function (idx) {
          return { uid: 'd' + par + 'c' + idx, deck: par, idx: idx,
            nivel: 1 };
        });
        p.fora = [];
        p.saiu = [];
      });
    }
    state.active = null;
    state.roundWinnerId = null;
    if (comSorteio) {
      state.starterIdx = Math.floor(rand(state) * n);
      state.sorteio = { round: state.round,
        starterId: state.players[state.starterIdx].id };
    } else {
      state.starterIdx = (state.starterIdx + 1) % n;
      state.sorteio = null;
    }
    state.currentIdx = state.starterIdx;
    state.phase = 'playing';
  }
  /* Estoura uma carta: sobe um nível. No N4, sai definitivamente
     (vai para `saiu` do dono e nunca volta). Devolve o registro do
     estouro p/ animação, ou null se a carta não estava onde devia. */
  function estourarCarta(dono, card) {
    var de = card.nivel;
    if (de >= 4) {
      dono.saiu.push(card);
      return { uid: card.uid, deck: card.deck, idx: card.idx,
        de: 4, para: null, saiu: true };
    }
    card.nivel = de + 1;
    dono.dentro.push(card);
    return { uid: card.uid, deck: card.deck, idx: card.idx,
      de: de, para: card.nivel, saiu: false };
  }
  /* O que quem passa é obrigado a fazer, além de encerrar a disputa:
     - 'volta': tem carta elegível fora (nível < 4) — escolhe uma de
       fora para voltar para dentro, no mesmo nível (curinga N4 nunca
       volta);
     - 'estoura': sem elegível fora, mas tem carta dentro — estoura
       uma de dentro, à escolha dele;
     - 'nada': sem elegível fora e sem carta dentro (só N4 fora ou
       nada) — passa sem voltar nada, sem travar. */
  function passOptions(player) {
    var elegiveis = player.fora.filter(function (c) {
      return c.nivel < 4;
    });
    if (elegiveis.length) {
      return { tipo: 'volta',
        uids: elegiveis.map(function (c) { return c.uid; }) };
    }
    if (player.dentro.length) {
      return { tipo: 'estoura',
        uids: player.dentro.map(function (c) { return c.uid; }) };
    }
    return { tipo: 'nada', uids: [] };
  }
  function err(message) { return { ok: false, error: message }; }
  var OK = { ok: true };

  function applyAction(state, actorId, action) {
    if (!action || typeof action.type !== 'string') {
      return err('Ação inválida.');
    }
    switch (action.type) {
      case 'addPlayer': {
        if (state.phase !== 'lobby') {
          return err('A partida já começou.');
        }
        var np = action.player || {};
        var nome = String(np.name || '').trim().slice(0, 30);
        if (!np.id || !nome) return err('Nome inválido.');
        if (findPlayer(state, np.id)) return err('Você já está na sala.');
        if (state.players.length >= MAX_JOGADORES) {
          return err('A sala já tem ' + MAX_JOGADORES + ' jogadores.');
        }
        state.players.push(novoJogador(np.id, nome,
          pickPlayerColor(state, nome, np.color)));
        state.lastEvent = { kind: 'entrou', actorId: np.id };
        return OK;
      }
      case 'removePlayer': {
        if (state.phase !== 'lobby') {
          return err('Só dá para sair da lista antes de começar.');
        }
        if (action.targetId !== actorId) {
          return err('Cada um só tira a si mesmo da sala.');
        }
        var ri = playerIndex(state, actorId);
        if (ri === -1) return err('Jogador não está na sala.');
        state.players.splice(ri, 1);
        state.lastEvent = { kind: 'saiuDaSala', actorId: actorId };
        return OK;
      }
      case 'setColor': {
        var me = findPlayer(state, actorId);
        if (!me) return err('Jogador não está na sala.');
        if (!corValida(action.color)) return err('Cor inválida.');
        if (me.color === action.color) return OK;
        var donoCor = state.players.filter(function (p) {
          return p.color === action.color;
        })[0];
        if (donoCor) donoCor.color = me.color; // troca entre os dois
        me.color = action.color;
        state.lastEvent = { kind: 'cor', actorId: actorId };
        return OK;
      }
      case 'start': {
        if (!findPlayer(state, actorId)) {
          return err('Jogador não está na sala.');
        }
        if (state.phase !== 'lobby') return err('A partida já começou.');
        if (state.players.length < 2) {
          return err('Precisa de pelo menos 2 jogadores pra começar.');
        }
        if (state.players.length % 2 !== 0) {
          return err('precisa ser número par pra começar');
        }
        state.round = 1;
        state.players.forEach(function (p) {
          p.star = false; p.wins = 0;
        });
        state.matchWinnerId = null;
        dealRound(state, true); // 1ª rodada: quem começa é sorteado
        state.lastEvent = { kind: 'sorteio',
          starterId: state.players[state.starterIdx].id,
          round: state.round };
        return OK;
      }
      case 'play': {
        if (state.phase !== 'playing') {
          return err('A rodada não está em andamento.');
        }
        var atual = currentPlayer(state);
        if (!atual || atual.id !== actorId) {
          return err('Não é a sua vez.');
        }
        var escolhidas = Array.isArray(action.cards) ? action.cards : [];
        if (escolhidas.length < 1 || escolhidas.length > 3) {
          return err('Escolha de 1 a 3 cartas de dentro da Panela.');
        }
        var cartas = [], declarados = [], vistos = {};
        for (var i = 0; i < escolhidas.length; i++) {
          var esc = escolhidas[i] || {};
          if (vistos[esc.uid]) return err('Carta repetida na formação.');
          vistos[esc.uid] = true;
          var carta = atual.dentro.filter(function (c) {
            return c.uid === esc.uid;
          })[0];
          if (!carta) {
            return err('Só dá para apresentar cartas de dentro da Panela.');
          }
          if (!validDeclared(carta, esc.declared)) {
            return err(carta.nivel === 3
              ? 'No Nível 3, declare um dos dois valores impressos.'
              : carta.nivel === 4
                ? 'O curinga vale qualquer número de 1 a 16.'
                : 'Valor declarado não é o da carta.');
          }
          cartas.push(carta);
          declarados.push(esc.declared);
        }
        var formacao = classifyFormation(declarados);
        if (!formacao) {
          return err('Isso não é uma formação válida: carta única, ' +
            'sequência de duas ou três, par ou trinca.');
        }
        if (!superaFormacao(formacao, state.active, state.escalada,
            cartas.length === atual.dentro.length)) {
          return err(!state.active
            ? 'Com Escalada, quem abre a disputa começa com uma ' +
              'carta só.'
            : 'A formação precisa superar a que está na mesa.');
        }
        /* formação anterior superada: o dono recolhe e estoura cada
           carta (sobe de nível; N4 sai definitivamente) */
        var superouId = null, estouradas = [];
        if (state.active) {
          var donoAnterior = findPlayer(state, state.active.playerId);
          superouId = donoAnterior.id;
          state.active.cards.forEach(function (c) {
            estouradas.push(estourarCarta(donoAnterior, c));
          });
          state.active = null;
        }
        /* apresenta: as cartas saem de dentro e vão para a mesa */
        var uidsJogadas = {};
        cartas.forEach(function (c) { uidsJogadas[c.uid] = true; });
        atual.dentro = atual.dentro.filter(function (c) {
          return !uidsJogadas[c.uid];
        });
        var insuperavel = formacaoInsuperavel(formacao,
          state.escalada);
        state.active = { playerId: atual.id, cards: cartas,
          declared: declarados, cat: formacao.cat, nome: formacao.nome,
          valor: formacao.valor, qtd: formacao.qtd,
          insuperavel: insuperavel };
        var evento = { kind: 'play', actorId: atual.id,
          formacao: { cat: formacao.cat, nome: formacao.nome,
            valor: formacao.valor, qtd: formacao.qtd },
          superouId: superouId, estouradas: estouradas, vitoria: false,
          insuperavel: false };
        state.lastEvent = evento;
        /* vitória da rodada imediata: apresentou e ficou sem Pipoca
           dentro da Panela — sem esperar passe */
        if (atual.dentro.length === 0) {
          atual.wins += 1;
          atual.star = atual.wins >= 1;
          state.roundWinnerId = atual.id;
          evento.vitoria = true;
          /* vitória imediata dispensa o passe: não é o caso da
             formação insuperável esperando quem perde passar */
          if (atual.wins >= 2) {
            state.matchWinnerId = atual.id;
            state.phase = 'matchEnd';
          } else {
            state.phase = 'roundEnd';
          }
          return OK;
        }
        /* insuperável (trinca de 16): o dono já ganhou a disputa;
           o próximo não pode jogar por cima — só faz a ação de
           quem passa (trazer carta de fora de volta para dentro
           da Panela, ou estourar uma de dentro sem elegível) */
        evento.insuperavel = insuperavel;
        state.currentIdx = (state.currentIdx + 1) % state.players.length;
        return OK;
      }
      case 'pass': {
        if (state.phase !== 'playing') {
          return err('A rodada não está em andamento.');
        }
        var passador = currentPlayer(state);
        if (!passador || passador.id !== actorId) {
          return err('Não é a sua vez.');
        }
        if (state.active && state.active.playerId === actorId) {
          return err('A formação na mesa já é sua.');
        }
        /* abertura: passar só quando não tem carta dentro (quem deve
           abrir/responder sem carta dentro só pode passar). Com
           formação ativa, passar é sempre uma opção. */
        if (!state.active && passador.dentro.length > 0) {
          return err('Você abre a disputa: apresente uma formação.');
        }
        var opcoes = passOptions(passador);
        var voltouUid = null, estourou = null;
        if (opcoes.tipo === 'volta') {
          if (opcoes.uids.indexOf(action.voltaUid) === -1) {
            return err('Escolha uma carta de fora para voltar ' +
              'para dentro da Panela (curinga não volta).');
          }
          var voltando = passador.fora.filter(function (c) {
            return c.uid === action.voltaUid;
          })[0];
          passador.fora = passador.fora.filter(function (c) {
            return c.uid !== action.voltaUid;
          });
          /* volta no MESMO nível, sem estourar/evoluir (manual
             pág. 08/18) — cópia explícita com o nível intacto;
             estourarCarta NÃO é chamado neste caminho e o evento
             vai com estourou: null (sem animação de Evoluiu) */
          passador.dentro.push({ uid: voltando.uid,
            deck: voltando.deck, idx: voltando.idx,
            nivel: voltando.nivel });
          voltouUid = voltando.uid;
        } else if (opcoes.tipo === 'estoura') {
          if (opcoes.uids.indexOf(action.estouraUid) === -1) {
            return err('Sem carta elegível fora, escolha uma de ' +
              'dentro para estourar.');
          }
          var estourando = passador.dentro.filter(function (c) {
            return c.uid === action.estouraUid;
          })[0];
          passador.dentro = passador.dentro.filter(function (c) {
            return c.uid !== action.estouraUid;
          });
          estourou = estourarCarta(passador, estourando);
        }
        /* um passe encerra a disputa: o dono da formação não superada
           põe aquelas cartas fora, sem mudar de nível */
        var donoId = null;
        if (state.active) {
          var dono = findPlayer(state, state.active.playerId);
          donoId = dono.id;
          state.active.cards.forEach(function (c) { dono.fora.push(c); });
          state.active = null;
        }
        /* nova abertura: com 4+, o próximo depois de quem passou
           (pulando o dono, se for ele); a 2, o dono abre. Sem dono
           (passe forçado na abertura), abre o próximo. */
        var n = state.players.length;
        var proximoIdx;
        if (donoId && n === 2) {
          proximoIdx = playerIndex(state, donoId);
        } else {
          proximoIdx = (state.currentIdx + 1) % n;
          if (donoId && state.players[proximoIdx].id === donoId) {
            proximoIdx = (proximoIdx + 1) % n;
          }
        }
        state.currentIdx = proximoIdx;
        state.lastEvent = { kind: 'pass', actorId: actorId,
          donoId: donoId, voltouUid: voltouUid, estourou: estourou,
          proximoId: state.players[proximoIdx].id };
        return OK;
      }
      case 'reorder': {
        var donoMao = findPlayer(state, actorId);
        if (!donoMao) return err('Jogador não está na sala.');
        function reordenar(lista, ordem) {
          if (!Array.isArray(ordem) || ordem.length !== lista.length) {
            return null;
          }
          var porUid = {};
          lista.forEach(function (c) { porUid[c.uid] = c; });
          var nova = [];
          for (var j = 0; j < ordem.length; j++) {
            if (!porUid[ordem[j]]) return null;
            nova.push(porUid[ordem[j]]);
            delete porUid[ordem[j]];
          }
          return nova;
        }
        if (action.dentro != null) {
          var novoDentro = reordenar(donoMao.dentro, action.dentro);
          if (!novoDentro) return err('Ordem da mão inválida.');
          donoMao.dentro = novoDentro;
        }
        if (action.fora != null) {
          var novoFora = reordenar(donoMao.fora, action.fora);
          if (!novoFora) return err('Ordem da mão inválida.');
          donoMao.fora = novoFora;
        }
        state.lastEvent = { kind: 'reorder', actorId: actorId };
        return OK;
      }
      case 'nextRound': {
        if (!findPlayer(state, actorId)) {
          return err('Jogador não está na sala.');
        }
        if (state.phase !== 'roundEnd') {
          return err('A rodada ainda não acabou.');
        }
        /* quem venceu a rodada é quem inicia a nova (os outros
           veem "Aguardando NOME iniciar a nova rodada") */
        if (state.roundWinnerId && actorId !== state.roundWinnerId) {
          return err('Quem venceu a rodada inicia a nova.');
        }
        state.round += 1;
        dealRound(state, false); // redistribui N1, estrelas mantidas
        state.lastEvent = { kind: 'novaRodada',
          starterId: state.players[state.starterIdx].id,
          round: state.round };
        return OK;
      }
      case 'newMatch': {
        if (!findPlayer(state, actorId)) {
          return err('Jogador não está na sala.');
        }
        if (state.phase !== 'matchEnd') {
          return err('A partida ainda não acabou.');
        }
        state.round = 1;
        state.players.forEach(function (p) {
          p.star = false; p.wins = 0;
        });
        state.matchWinnerId = null;
        dealRound(state, true); // partida nova: sorteio de novo
        state.lastEvent = { kind: 'sorteio',
          starterId: state.players[state.starterIdx].id,
          round: state.round, novaPartida: true };
        return OK;
      }
      default:
        return err('Ação desconhecida.');
    }
  }

  /* Visão de um jogador: só nome/cor/estrela/vez dos outros e a
     formação ativa pública — NUNCA quantas cartas o outro tem (nem
     dentro, nem fora). A própria mão vai inteira. Detalhe privado do
     último evento (qual carta voltou/estourou ao passar) só para o
     dono; estouro da formação superada só para quem recolheu. */
  function viewFor(state, playerId, presence) {
    var eu = findPlayer(state, playerId);
    var atual = currentPlayer(state);
    var evento = state.lastEvent ? cloneJson(state.lastEvent) : null;
    if (evento) {
      if (evento.kind === 'play' && evento.superouId !== playerId) {
        delete evento.estouradas;
      }
      if (evento.kind === 'pass' && evento.actorId !== playerId) {
        delete evento.voltouUid;
        delete evento.estourou;
      }
    }
    return {
      phase: state.phase,
      escalada: !!state.escalada,
      round: state.round,
      youId: playerId,
      currentId: atual ? atual.id : null,
      starterId: state.players[state.starterIdx]
        ? state.players[state.starterIdx].id : null,
      sorteio: state.sorteio ? cloneJson(state.sorteio) : null,
      canStart: canStart(state),
      jogadores: state.players.length,
      players: state.players.map(function (p, i) {
        return { id: p.id, name: p.name, color: p.color,
          star: !!p.star, wins: p.wins || 0,
          connected: presence ? !!presence[p.id] : true,
          isCurrent: state.phase === 'playing' && i === state.currentIdx,
          isActiveOwner: !!(state.active &&
            state.active.playerId === p.id) };
      }),
      you: eu ? { dentro: cloneJson(eu.dentro),
        fora: cloneJson(eu.fora), saiu: cloneJson(eu.saiu),
        star: !!eu.star, wins: eu.wins || 0 } : null,
      active: state.active ? {
        playerId: state.active.playerId,
        cards: state.active.cards.map(function (c, i) {
          return { uid: c.uid, deck: c.deck, idx: c.idx,
            nivel: c.nivel, declared: state.active.declared[i] };
        }),
        cat: state.active.cat, nome: state.active.nome,
        valor: state.active.valor, qtd: state.active.qtd,
        insuperavel: state.phase === 'playing' &&
          formacaoInsuperavel(state.active, state.escalada)
      } : null,
      passOptions: (eu && state.phase === 'playing' && atual &&
          atual.id === playerId) ? passOptions(eu) : null,
      roundWinnerId: state.roundWinnerId,
      matchWinnerId: state.matchWinnerId,
      lastEvent: evento,
      seq: state.seq
    };
  }

  /* ---------------- Relay público criptografado (MQTT) ----------------
   * Quem cria a sala gera um segredo de 128 bits que só vai no convite
   * (QR Code) ou no convite retido cifrado pela chave do código de 3
   * letras. Os nomes dos tópicos MQTT são derivados de
   * SHA-256(segredo) — o segredo nunca aparece no tópico — e cada
   * mensagem é cifrada com AES-GCM usando o segredo como chave, então
   * o servidor público só repassa texto cifrado. Todos publicam e
   * escutam o mesmo tópico da sala (peer-to-peer).
   *
   * Servidor (broker): quem cria tenta os servidores na ordem da lista
   * e fica no primeiro que responder; o índice desse servidor vai no
   * convite. Quem entra conecta SOMENTE nesse servidor (com reconexão
   * automática): cair para outro servidor não adiantaria, porque
   * celulares em servidores diferentes nunca se encontram. */
  var BROKERS = [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];

  var B64URL_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  function bytesToB64url(bytes) {
    var out = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      out += B64URL_CHARS[a >> 2];
      out += B64URL_CHARS[((a & 3) << 4) | ((b || 0) >> 4)];
      if (b != null) out += B64URL_CHARS[((b & 15) << 2) | ((c || 0) >> 6)];
      if (c != null) out += B64URL_CHARS[c & 63];
    }
    return out;
  }
  function b64urlToBytes(text) {
    var clean = String(text || '').replace(/[^A-Za-z0-9_-]/g, '');
    var bytes = [], acc = 0, bits = 0;
    for (var i = 0; i < clean.length; i++) {
      var v = B64URL_CHARS.indexOf(clean[i]);
      if (v === -1) continue;
      acc = (acc << 6) | v; bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
    }
    return new Uint8Array(bytes);
  }
  function randomBytes(n) {
    var bytes = new Uint8Array(n);
    global.crypto.getRandomValues(bytes);
    return bytes;
  }
  function randomHex(nBytes) {
    return Array.prototype.map.call(randomBytes(nBytes), function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
  }

  /* Convite: "<índice do servidor>.<segredo em base64url>" */
  function encodeInvite(secretBytes, brokerIndex) {
    return brokerIndex + '.' + bytesToB64url(secretBytes);
  }
  function decodeInvite(text) {
    var raw = String(text || '').trim();
    var m = raw.match(/entrar=([0-9]+\.[A-Za-z0-9_-]+)/) ||
            raw.match(/^([0-9]+\.[A-Za-z0-9_-]+)$/);
    if (!m) throw new Error('Esse convite não é um convite do jogo.');
    var dot = m[1].indexOf('.');
    var brokerIndex = Number(m[1].slice(0, dot));
    var secret = b64urlToBytes(m[1].slice(dot + 1));
    if (!(brokerIndex >= 0 && brokerIndex < BROKERS.length) ||
        secret.length !== 16) {
      throw new Error('Convite incompleto ou danificado.');
    }
    return { brokerIndex: brokerIndex, secret: secret };
  }
  function inviteUrl(baseUrl, secretBytes, brokerIndex) {
    /* ?v=N força o celular de quem entra a buscar a página nova em vez
       de uma cópia antiga guardada; o convite vai no #fragmento */
    return String(baseUrl).split('#')[0].split('?')[0] +
      '?v=' + VERSAO_ATUAL + '#entrar=' +
      encodeInvite(secretBytes, brokerIndex);
  }

  /* Código curto da sala: 3 letras, sempre letras (nunca números nem
     caractere especial), sem letras ambíguas (I/L/O ficam fora, pela
     legibilidade). O código é independente do segredo da sala: nasce
     sorteado, fica guardado na partida salva, viaja entre os pares e
     pode ser trocado pela setinha ↻ sem desconectar ninguém. Como 3
     letras colidem (23^3), quem gera confere antes se o código está
     livre e quem entra pelo código confere os candidatos (ver
     chooseCodeCandidates): se houver mais de uma sala com o mesmo
     código, ele escolhe pela lista de quem já está nela. */
  var ROOM_CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  function normalizeRoomCode(text) {
    var clean = String(text || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (clean.length !== 3) return null;
    for (var i = 0; i < clean.length; i++) {
      if (ROOM_CODE_CHARS.indexOf(clean[i]) === -1) return null;
    }
    return clean;
  }
  function randomRoomCode() {
    var bytes = randomBytes(3), code = '';
    for (var i = 0; i < 3; i++) {
      code += ROOM_CODE_CHARS[bytes[i] % ROOM_CODE_CHARS.length];
    }
    return code;
  }
  function sha256Bytes(parts) {
    var total = 0;
    parts.forEach(function (part) { total += part.length; });
    var buf = new Uint8Array(total), pos = 0;
    parts.forEach(function (part) { buf.set(part, pos); pos += part.length; });
    return global.crypto.subtle.digest('SHA-256', buf)
      .then(function (hash) { return new Uint8Array(hash); });
  }
  /* O convite também fica guardado (retido) num tópico derivado do
     hash do código, cifrado com chave derivada do próprio código
     (PBKDF2): quem digita o código certo encontra e abre o convite;
     o tópico não contém o código em claro nem o segredo. */
  function roomCodeTopic(code) {
    return sha256Bytes([new TextEncoder().encode(
        'pipoca-codigo-topico-v1:' + code)])
      .then(function (hash) {
        var hex = Array.prototype.map.call(hash, function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('').slice(0, 32);
        return 'pipoca1/codigo/' + hex;
      });
  }
  function importCodeKey(code) {
    return global.crypto.subtle.importKey('raw',
      new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return global.crypto.subtle.deriveKey(
          { name: 'PBKDF2',
            salt: new TextEncoder().encode('pipoca-codigo-chave-v1'),
            iterations: 100000, hash: 'SHA-256' },
          base, { name: 'AES-GCM', length: 256 }, false,
          ['encrypt', 'decrypt']);
      });
  }
  /* Conteúdo retido do código: JSON com o convite, o próprio código,
     quando foi publicado (ts), quem já está na sala e a fase — é o que
     permite conferir colisão de código. Código trocado pela ↻ deixa
     um aviso de revogado no código antigo. */
  function encryptInviteForCode(code, inviteText, meta) {
    var iv = randomBytes(12);
    var inner = JSON.stringify({
      v: 1, invite: inviteText || null, code: code,
      ts: (meta && meta.ts) || Date.now(),
      revogado: !!(meta && meta.revogado),
      nomes: (meta && meta.nomes) || [],
      fase: (meta && meta.fase) || null
    });
    return importCodeKey(code).then(function (key) {
      return global.crypto.subtle.encrypt(
        { name: 'AES-GCM', iv: iv,
          additionalData: new TextEncoder().encode(
            'pipoca-codigo-convite-v1') },
        key, new TextEncoder().encode(inner));
    }).then(function (cipher) {
      return JSON.stringify({ v: 1, iv: bytesToB64url(iv),
        data: bytesToB64url(new Uint8Array(cipher)) });
    });
  }
  function decryptInviteWithCode(code, text) {
    var env;
    try { env = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
    if (!env || env.v !== 1 || typeof env.iv !== 'string' ||
        typeof env.data !== 'string') return Promise.resolve(null);
    return importCodeKey(code).then(function (key) {
      return global.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64urlToBytes(env.iv),
          additionalData: new TextEncoder().encode(
            'pipoca-codigo-convite-v1') },
        key, b64urlToBytes(env.data));
    }).then(function (plain) {
      var inner = JSON.parse(new TextDecoder().decode(plain));
      if (!inner || inner.v !== 1) return null;
      return { invite: inner.invite || null, code: inner.code || code,
        ts: inner.ts || 0, revogado: !!inner.revogado,
        nomes: Array.isArray(inner.nomes) ? inner.nomes : [],
        fase: inner.fase || null };
    }).catch(function () { return null; }); // código errado/adulterado
  }
  /* Dos convites retidos encontrados nos servidores para um código,
     decide: salas distintas (segredos diferentes) viram candidatos —
     quem entra escolhe se houver mais de uma; aviso de código trocado
     mais novo que qualquer convite significa código antigo revogado. */
  function chooseCodeCandidates(candidates) {
    var porSegredo = {}, revogadoTs = -1;
    (candidates || []).forEach(function (c) {
      if (!c) return;
      if (c.revogado) {
        if ((c.ts || 0) > revogadoTs) revogadoTs = c.ts || 0;
        return;
      }
      if (!c.invite) return;
      var segredo;
      try { segredo = bytesToB64url(decodeInvite(c.invite).secret); }
      catch (e) { return; }
      if (!porSegredo[segredo] || (c.ts || 0) > (porSegredo[segredo].ts || 0)) {
        porSegredo[segredo] = c;
      }
    });
    var salas = Object.keys(porSegredo).map(function (k) {
      return porSegredo[k];
    }).sort(function (a, b) { return (b.ts || 0) - (a.ts || 0); });
    if (!salas.length) {
      return revogadoTs >= 0 ? { revogado: true, salas: [] }
        : { revogado: false, salas: [] };
    }
    if (revogadoTs > (salas[0].ts || 0) && salas.length === 1) {
      return { revogado: true, salas: [] };
    }
    return { revogado: false, salas: salas };
  }

  function deriveTopics(secretBytes) {
    return global.crypto.subtle.digest('SHA-256', secretBytes)
      .then(function (hash) {
        var hex = Array.prototype.map.call(new Uint8Array(hash),
          function (b) {
            return ('0' + b.toString(16)).slice(-2);
          }).join('').slice(0, 32);
        return { sala: 'pipoca1/' + hex + '/sala', room: hex };
      });
  }
  function importRoomKey(secretBytes) {
    return global.crypto.subtle.importKey('raw', secretBytes,
      { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  }
  function envelopeAad(from, to, seq) {
    return new TextEncoder().encode(from + '|' + to + '|' + seq);
  }
  /* Envelope: campos de roteamento em claro (from/to/seq), conteúdo
     cifrado. from/to/seq também vão como dados autenticados: mexer
     neles invalida a mensagem. */
  function encryptEnvelope(key, from, to, seq, message) {
    var iv = randomBytes(12);
    var plain = new TextEncoder().encode(JSON.stringify(message));
    return global.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv,
        additionalData: envelopeAad(from, to, seq) },
      key, plain).then(function (cipher) {
        return JSON.stringify({
          v: 1, from: from, to: to, seq: seq,
          iv: bytesToB64url(iv),
          data: bytesToB64url(new Uint8Array(cipher))
        });
      });
  }
  function decryptEnvelope(key, text) {
    var env;
    try { env = JSON.parse(text); } catch (e) { return Promise.resolve(null); }
    if (!env || env.v !== 1 || typeof env.from !== 'string' ||
        typeof env.to !== 'string' || typeof env.seq !== 'number' ||
        typeof env.iv !== 'string' || typeof env.data !== 'string') {
      return Promise.resolve(null);
    }
    return global.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(env.iv),
        additionalData: envelopeAad(env.from, env.to, env.seq) },
      key, b64urlToBytes(env.data)).then(function (plain) {
        var message = JSON.parse(new TextDecoder().decode(plain));
        return { from: env.from, to: env.to, seq: env.seq,
          message: message };
      }).catch(function () { return null; }); // chave errada/adulterado
  }

  /* Dedupe limitado (QoS 1 pode entregar duplicado) e guarda de
     sequência por remetente. */
  function makeDeduper(limit) {
    var seen = {}, order = [];
    return {
      isDuplicate: function (id) {
        if (seen[id]) return true;
        seen[id] = true; order.push(id);
        if (order.length > (limit || 500)) delete seen[order.shift()];
        return false;
      }
    };
  }
  function makeSeqGuard() {
    var lastBySender = {};
    return {
      accept: function (sender, seq) {
        if (typeof seq !== 'number') return false;
        if (lastBySender[sender] != null && seq <= lastBySender[sender]) {
          return false;
        }
        lastBySender[sender] = seq;
        return true;
      }
    };
  }

  /* ---------------- Peer-to-peer: estado replicado ----------------
   * Todos os celulares guardam o estado completo e aplicam as mesmas
   * ações na mesma ordem. Cada ação replicada leva o número de
   * sequência da partida (state.seq + 1) e o id de quem fez. Como o
   * jogo é por turnos, só o jogador da vez age (além de
   * entrar/sair/começar/avançar), então conflitos são raros:
   * duplicada é ignorada, buraco pede sincronização (snapshot de
   * qualquer par presente) e empate de sequência (dois entrando/
   * começando ao mesmo tempo) resolve pelo menor id de ator — quem
   * perde desfaz a própria, aplica a vencedora e tenta de novo.
   * A aleatoriedade do motor usa rngState dentro do estado: mesmo
   * estado + mesma ação = mesmo resultado em todos os celulares.
   * Presença (quem está conectado) é local, fora do estado replicado. */
  var VERSAO_ATUAL = 35;
  var PROTO = 1;
  function cloneJson(o) { return JSON.parse(JSON.stringify(o)); }
  function sanitizeState(state) {
    var copy = cloneJson(state);
    if (typeof copy.seq !== 'number') copy.seq = 0;
    copy.escalada = !!copy.escalada;
    if (!Array.isArray(copy.players)) copy.players = [];
    copy.players.forEach(function (p) {
      if (!Array.isArray(p.dentro)) p.dentro = [];
      if (!Array.isArray(p.fora)) p.fora = [];
      if (!Array.isArray(p.saiu)) p.saiu = [];
      p.star = !!p.star;
      if (typeof p.wins !== 'number') p.wins = p.star ? 1 : 0;
    });
    ensurePlayerColors(copy);
    if (typeof copy.round !== 'number') copy.round = 1;
    if (typeof copy.starterIdx !== 'number') copy.starterIdx = 0;
    if (typeof copy.currentIdx !== 'number') copy.currentIdx = 0;
    if (copy.active !== null && typeof copy.active !== 'object') {
      copy.active = null;
    }
    if (!Array.isArray(copy.rngExtra) || copy.rngExtra.length !== 3 ||
        copy.rngExtra.some(function (w) { return typeof w !== 'number'; })) {
      delete copy.rngExtra;
    }
    if (typeof copy.rngState !== 'number') copy.rngState = 0;
    return copy;
  }
  /* Decide como quem chega entra, a partir do snapshot recebido. */
  function planJoin(state, myId, name) {
    var clean = String(name || '').trim().slice(0, 30);
    var mine = findPlayer(state, myId);
    if (mine) return { kind: 'resume', playerId: mine.id };
    var sameName = state.players.filter(function (p) {
      return p.name.toLowerCase() === clean.toLowerCase();
    })[0];
    if (sameName) return { kind: 'claim', playerId: sameName.id };
    if (state.phase !== 'lobby') {
      return { kind: 'error',
        message: 'A partida já começou e não há um jogador chamado ' +
          clean + ' nela. Confira o nome ou espere a próxima.' };
    }
    if (state.players.length >= MAX_JOGADORES) {
      return { kind: 'error',
        message: 'A sala já tem ' + MAX_JOGADORES + ' jogadores.' };
    }
    return { kind: 'add', playerId: myId };
  }
  /* Entrada explícita (código ou QR Code) manda no destino: mesmo
     havendo partida salva de outra sala, entra na sala do convite. A
     salva só é retomada pelo botão "Continuar partida salva". */
  function entryDestination(saved, invite) {
    if (!saved || !saved.secret || !invite || !invite.secret) {
      return 'sem-salva';
    }
    return saved.secret === bytesToB64url(invite.secret)
      ? 'mesma-sala' : 'outra-sala';
  }
  /* O convite encontrado pelo código tem que ser mesmo daquele código. */
  function inviteMatchesCode(code, found) {
    var normalized = normalizeRoomCode(code);
    if (!normalized || !found || typeof found !== 'object') {
      return Promise.resolve(false);
    }
    return Promise.resolve(normalizeRoomCode(found.code) === normalized &&
      !found.revogado && !!found.invite);
  }

  function makePeer(opts) {
    var peer = {
      peerId: opts.peerId,
      myId: opts.myId || opts.peerId,
      name: opts.name || 'Jogador',
      state: null,
      presence: {}, // playerId -> {name, peer, last, offline}
      joined: false
    };
    var send = opts.send || function () {};
    var onChange = opts.onChange || function () {};
    var onPresence = opts.onPresence || function () {};
    var onIncompatible = opts.onIncompatible || function () {};
    var getRoomCode = opts.getRoomCode || function () { return null; };
    var onRoomCode = opts.onRoomCode || function () {};
    var now = opts.now || function () { return Date.now(); };
    var buffer = {}; // seq -> mensagem de ação esperando o buraco fechar
    var lastApplied = null; // {seq, actor, action, prev} p/ resolver empate
    var syncWanted = false;
    var lastSyncRequestAt = -Infinity;
    var knownRemoteSeq = -1; // maior seq que outro aparelho já anunciou
    var SYNC_RETRY_MS = 4000;
    function noteRemoteSeq(seq) {
      if (typeof seq === 'number' && seq > knownRemoteSeq) {
        knownRemoteSeq = seq;
      }
    }
    function hasGap() {
      var mine = peer.seq();
      return Object.keys(buffer).some(function (k) {
        return Number(k) > mine + 1 || mine < 0;
      });
    }
    function behind() {
      return knownRemoteSeq > peer.seq() || hasGap();
    }
    function caughtUp() {
      if (!behind()) syncWanted = false;
    }

    function emit(to, msg) {
      msg.proto = PROTO;
      send(to, msg);
    }
    peer.emit = emit;
    peer.seq = function () { return peer.state ? peer.state.seq : -1; };

    peer.setGenesis = function (state) {
      peer.state = sanitizeState(state);
      peer.joined = true;
      lastApplied = null;
      buffer = {};
      syncWanted = false;
      noteRemoteSeq(peer.state.seq);
      onChange(peer.state, { kind: 'genesis' });
    };
    peer.adoptSnapshot = function (state) {
      peer.state = sanitizeState(state);
      lastApplied = null;
      noteRemoteSeq(peer.state.seq);
      onChange(peer.state, { kind: 'snapshot' });
      processBuffer();
      caughtUp();
    };
    function codigoAtual() {
      var c = getRoomCode();
      return c && c.code ? { roomCode: c.code, roomCodeTs: c.ts || 0 } : {};
    }
    /* Pedido de snapshot com repetição: uma ação (ou o próprio
       snapshot) perdida no relay não pode travar este aparelho no
       estado velho. Sem force, repete no máximo a cada
       SYNC_RETRY_MS — mas repete, sem ficar preso no syncWanted. */
    peer.requestSync = function (force) {
      var t = now();
      if (!force && t - lastSyncRequestAt < SYNC_RETRY_MS) return false;
      lastSyncRequestAt = t;
      syncWanted = true;
      emit('todos', Object.assign({ type: 'sync-request',
        playerId: peer.myId, name: peer.name, haveSeq: peer.seq() },
        codigoAtual()));
      return true;
    };
    /* Chamado periodicamente (heartbeat da interface): se este
       aparelho ficou para trás ou há buraco no buffer, pede o
       snapshot de novo até alcançar os outros. */
    peer.checkSync = function () {
      if (behind()) return peer.requestSync();
      caughtUp();
      return false;
    };
    peer.announcePresence = function (to) {
      emit(to || 'todos', Object.assign({ type: 'presenca',
        playerId: peer.myId, name: peer.name, seq: peer.seq() },
        codigoAtual()));
    };
    /* código trocado pela setinha ↻: avisa todos na sala, sem mexer no
       estado do jogo nem desconectar ninguém */
    peer.announceRoomCode = function (code, ts) {
      emit('todos', { type: 'codigo-novo', playerId: peer.myId,
        name: peer.name, roomCode: code, roomCodeTs: ts || Date.now() });
    };
    peer.askPresence = function () {
      emit('todos', { type: 'quem-esta-ai', playerId: peer.myId,
        name: peer.name });
    };
    peer.announceLeave = function () {
      emit('todos', { type: 'sair', playerId: peer.myId, name: peer.name });
    };

    function commit(trial, actor, action, prev) {
      peer.state = trial;
      lastApplied = { seq: trial.seq, actor: actor,
        action: cloneJson(action), prev: prev };
      noteRemoteSeq(trial.seq);
      caughtUp();
      onChange(peer.state, { kind: 'action', actor: actor, action: action });
    }
    /* Aplica localmente (validando numa cópia) e transmite p/ os outros. */
    peer.doAction = function (action) {
      if (!peer.state) return err('Ainda sincronizando com a sala…');
      var trial = cloneJson(peer.state);
      var result = applyAction(trial, peer.myId, action);
      if (!result.ok) return result;
      var prev = peer.state;
      trial.seq = prev.seq + 1;
      commit(trial, peer.myId, action, prev);
      emit('todos', { type: 'acao', seq: trial.seq, actor: peer.myId,
        playerId: peer.myId, name: peer.name,
        action: cloneJson(action) });
      processBuffer();
      return result;
    };

    function applyRemote(msg) {
      var trial = cloneJson(peer.state);
      var result = applyAction(trial, msg.actor, msg.action);
      if (!result.ok) { peer.requestSync(true); return false; }
      var prev = peer.state;
      trial.seq = msg.seq;
      commit(trial, msg.actor, msg.action, prev);
      return true;
    }
    function processBuffer() {
      if (!peer.state) return;
      var next = buffer[peer.state.seq + 1];
      while (next) {
        delete buffer[next.seq];
        if (!applyRemote(next)) return;
        next = buffer[peer.state.seq + 1];
      }
      Object.keys(buffer).forEach(function (k) {
        if (Number(k) <= peer.state.seq) delete buffer[k];
      });
      if (hasGap()) peer.requestSync();
      else caughtUp();
    }
    function handleAction(msg) {
      if (typeof msg.seq !== 'number' || !msg.action) return;
      noteRemoteSeq(msg.seq);
      if (!peer.state) {
        buffer[msg.seq] = msg;
        peer.requestSync();
        return;
      }
      if (msg.seq === peer.state.seq + 1) {
        applyRemote(msg);
        processBuffer();
        return;
      }
      if (msg.seq > peer.state.seq + 1) {
        buffer[msg.seq] = msg;
        peer.requestSync();
        return;
      }
      /* seq <= atual: duplicada — ou empate de sequência com outra ação */
      if (msg.seq === peer.state.seq && lastApplied &&
          msg.actor !== lastApplied.actor &&
          JSON.stringify(msg.action) !== JSON.stringify(lastApplied.action) &&
          String(msg.actor) < String(lastApplied.actor)) {
        var mine = lastApplied;
        peer.state = mine.prev;
        lastApplied = null;
        if (applyRemote(msg) && mine.actor === peer.myId) {
          peer.doAction(mine.action); // se ainda valer, volta com seq novo
        }
        processBuffer();
      }
    }

    peer.receive = function (from, msg) {
      if (!msg || msg.proto !== PROTO) { onIncompatible(from, msg); return; }
      var presenceWasKnown = !!(msg.playerId &&
        peer.presence[msg.playerId] && !peer.presence[msg.playerId].offline);
      if (msg.playerId) {
        var before = peer.presence[msg.playerId];
        peer.presence[msg.playerId] = {
          name: msg.name || (before && before.name) || '?',
          peer: from, last: now(), offline: msg.type === 'sair'
        };
        if (msg.type === 'presenca' || msg.type === 'sair') {
          onPresence(peer.presence);
        }
      }
      if (msg.roomCode) onRoomCode(msg.roomCode, msg.roomCodeTs || 0, from);
      switch (msg.type) {
        case 'codigo-novo':
          break; // tratado acima, pelo onRoomCode
        case 'acao':
          handleAction(msg);
          break;
        case 'sync-request':
          if (peer.state && peer.joined && from !== peer.peerId) {
            emit(from, Object.assign({ type: 'snapshot',
              playerId: peer.myId, name: peer.name, seq: peer.state.seq,
              state: sanitizeState(peer.state) }, codigoAtual()));
          }
          break;
        case 'snapshot':
          noteRemoteSeq(msg.seq);
          if (msg.state && (!peer.state || msg.seq > peer.state.seq)) {
            peer.adoptSnapshot(msg.state);
          } else if (behind()) {
            peer.requestSync();
          }
          break;
        case 'quem-esta-ai':
          if (peer.state && peer.joined) peer.announcePresence(from);
          break;
        case 'presenca':
          /* presença carrega o seq de quem manda: se ele está na
             frente, uma ação se perdeu no caminho — pede snapshot
             já, sem esperar reconectar. */
          noteRemoteSeq(msg.seq);
          if (msg.playerId !== peer.myId &&
              typeof msg.seq === 'number' && msg.seq > peer.seq()) {
            peer.requestSync();
          }
          if (!presenceWasKnown && peer.state && peer.joined &&
              msg.playerId !== peer.myId) {
            peer.announcePresence(from);
          }
          break;
        case 'sair':
          break;
        default:
          break;
      }
    };
    return peer;
  }

  var api = {
    DECK_TABLE: DECK_TABLE, FORMACAO_NOMES: FORMACAO_NOMES,
    MAX_JOGADORES: MAX_JOGADORES,
    cardValues: cardValues, declaredOptions: declaredOptions,
    validDeclared: validDeclared, fixedValue: fixedValue,
    classifyFormation: classifyFormation,
    compareFormation: compareFormation, superaFormacao: superaFormacao,
    formacaoInsuperavel: formacaoInsuperavel,
    createGame: createGame, applyAction: applyAction, viewFor: viewFor,
    canStart: canStart, passOptions: passOptions,
    findPlayer: findPlayer, currentPlayer: currentPlayer,
    PLAYER_COLORS: PLAYER_COLORS,
    DEFAULT_PLAYER_COLORS: DEFAULT_PLAYER_COLORS,
    playerColorInfo: playerColorInfo, pickPlayerColor: pickPlayerColor,
    assignedPlayerColors: assignedPlayerColors,
    ensurePlayerColors: ensurePlayerColors,
    BROKERS: BROKERS, bytesToB64url: bytesToB64url,
    b64urlToBytes: b64urlToBytes,
    encodeInvite: encodeInvite, decodeInvite: decodeInvite,
    inviteUrl: inviteUrl,
    deriveTopics: deriveTopics, importRoomKey: importRoomKey,
    ROOM_CODE_CHARS: ROOM_CODE_CHARS,
    normalizeRoomCode: normalizeRoomCode,
    randomRoomCode: randomRoomCode, roomCodeTopic: roomCodeTopic,
    encryptInviteForCode: encryptInviteForCode,
    decryptInviteWithCode: decryptInviteWithCode,
    encryptEnvelope: encryptEnvelope, decryptEnvelope: decryptEnvelope,
    makeDeduper: makeDeduper, makeSeqGuard: makeSeqGuard,
    VERSAO_ATUAL: VERSAO_ATUAL, PROTO: PROTO,
    makePeer: makePeer, planJoin: planJoin,
    entryDestination: entryDestination,
    inviteMatchesCode: inviteMatchesCode,
    chooseCodeCandidates: chooseCodeCandidates,
    sanitizeState: sanitizeState,
    rand: rand, shuffle: shuffle
  };
  global.PIPOCA = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;

  if (typeof document === 'undefined') return; // Node (testes): sem interface

  /* ================= Interface (navegador) =================
   * Só modo escuro. Tema pipoca: amarelo/laranja sobre fundo escuro.
   * Só botões utilizáveis aparecem; Jogar só habilita quando a
   * seleção forma uma formação válida que supera a ativa (respeitando
   * a Escalada). Nomes sempre escapados e na cor do jogador. */
  var $app = document.getElementById('app');

  /* Modo claro (creme pipoca) / escuro (o de sempre): escolha
     salva no aparelho, botão ☀/☾ discreto no cabeçalho. */
  function aplicarTema() {
    var claro = ui.tema === 'claro';
    /* tema sempre explícito (claro OU escuro): nada do claro
       vaza pro escuro, inclusive a faixa de cima/safe-area */
    document.documentElement.setAttribute('data-tema',
      claro ? 'claro' : 'escuro');
    var fundo = claro ? '#fff3d6' : '#241305';
    document.documentElement.style.backgroundColor = fundo;
    if (document.body) document.body.style.backgroundColor = fundo;
    /* troca os <meta> por elementos novos: o Safari do iPhone
       nem sempre repinta a barra de cima só mudando o content */
    [['theme-color', fundo],
     ['color-scheme', claro ? 'light' : 'dark']].forEach(function (par) {
      var velho = document.querySelector(
        'meta[name="' + par[0] + '"]');
      var novo = document.createElement('meta');
      novo.setAttribute('name', par[0]);
      novo.setAttribute('content', par[1]);
      if (velho && velho.parentNode) {
        velho.parentNode.replaceChild(novo, velho);
      } else if (document.head) {
        document.head.appendChild(novo);
      }
    });
    var btn = document.getElementById('tema-botao');
    if (btn) {
      btn.textContent = claro ? '☾' : '☀';
      btn.setAttribute('aria-label',
        claro ? 'Modo escuro' : 'Modo claro');
      btn.title = claro ? 'Modo escuro' : 'Modo claro';
    }
  }
  var $modal = document.getElementById('modal');
  var $toast = document.getElementById('toast');

  var ui = {
    role: null,          // 'peer' quando está numa sala
    myId: null,
    view: null,
    state: null,         // cópia local do estado replicado
    peer: null,          // núcleo peer-to-peer (makePeer)
    relay: null,         // transporte das mensagens (MQTT criptografado)
    relayStatus: null,
    pendingInvite: null, // convite vindo do QR Code (#entrar=...)
    scanner: null,
    wakeLock: null,
    nomeDigitado: null,  // preserva o que a pessoa escreveu nos redesenhos
    codigoDigitado: '',
    inicioAberto: null,  // 'entrar' | null (expansão da tela inicial)
    corInicial: null,    // cor escolhida antes de entrar
    corInicialManual: false,
    tema: (function () {
      try {
        return localStorage.getItem('pipoca-tema') === 'claro'
          ? 'claro' : 'escuro';
      } catch (e) { return 'escuro'; }
    })(),
    escaladaCriar: (function () {
      try { return localStorage.getItem('pipoca-escalada') === '1'; }
      catch (e) { return false; }
    })(),
    qrAberto: false,     // QR Code do convite (sala/pop-up)
    conviteAberto: false,
    selecionadas: [],    // [{uid, declared}] escolhidas na área da frente
    evidenciaUid: null,  // carta do leque flutuando à frente, se houver
    evidenciaOrigem: null, // retângulo dela no leque (animação de sair)
    foraAberta: false,   // cartas de fora abertas em leque à frente
    foraModo: 'ver',     // 'ver' (tocou na Panela) | 'passar'
    foraAnimou: false,   // abertura animada já rodou nesta abertura
    animando: false,     // carta voando entre leque e área da frente
    voltouUid: null,     // carta que acabou de voltar de fora
    voltouUids: {},      // cartas que voltaram da formação superada
    voltouAte: 0,        // borda laranja escuro só por 30 segundos
    voltouSeq: -1,       // passe que trouxe a carta (não repetir)
    ultimaAcaoHtml: '',  // faixa da última ação, como no Sea Salt
    placarVisivel: false,
    vezAtiva: false,      // é a minha vez (fase do pulso do "Sua vez")
    vezDesde: 0,          // quando a vez chegou (fase do pulso)
    jogarDesde: 0,        // quando a escolha ficou jogável (piscadas)
    jogarAssinatura: '',  // escolha jogável atual (mudar reinicia)
    declararDesde: 0,     // desde quando falta declarar valor
    declararAssinatura: '', // cartas sem valor (mudar reinicia)
    insuperavelChave: '', // formação insuperável já apresentada
    insuperavelAte: 0,    // até quando a jogada fica em apresentação
    insuperavelAbriu: '', // chave cuja ação de passar já abriu sozinha
    suppressClickUntil: 0,
    ultimoEventoSeq: -1, // último lastEvent já anunciado nesta tela
    curingaPopup: null, // {atualUid, rascunho:{uid:valor|null}}
    vencedorEl: null,   // nó persistente da animação de vencedor
    vencedorTimers: [], // etapas da panela (redesenho não reinicia)
    vencedorPronta: false, // nome já apareceu: tocar fecha
    vencedorSeq: -1,    // ação da 2ª estrela já apresentada
    buscaCodigo: null,
    codigoCandidatos: null
  };
  try {
    var corGuardada = localStorage.getItem('pipoca-cor');
    if (corValida(corGuardada)) {
      ui.corInicial = corGuardada;
      ui.corInicialManual = true;
    }
  } catch (e) { /* sem localStorage: segue sem cor guardada */ }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  /* nome do jogador na cor que ele escolheu (variante legível) */
  function nomeCorHtml(nome, corId) {
    return '<span class="nome-jogador" style="color:' +
      playerColorInfo(corId, ui.tema === 'claro').texto + '">' + esc(nome) + '</span>';
  }
  function nomeDeHtml(p) {
    return nomeCorHtml(p ? p.name : '?', p && p.color);
  }
  function nomeIdHtml(view, id) {
    var p = view && view.players
      ? view.players.filter(function (x) { return x.id === id; })[0]
      : null;
    return nomeDeHtml(p);
  }
  function nomeCorToastHtml(nome, corId) {
    return '<span class="nome-jogador" style="color:' +
      playerColorInfo(corId).hex + '">' + esc(nome) + '</span>';
  }

  var toastTimer = null;
  function toast(msg, ms) {
    $toast.textContent = msg;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      $toast.classList.remove('show');
    }, ms || 4200);
  }
  function toastHtml(html, ms) {
    $toast.innerHTML = html;
    $toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      $toast.classList.remove('show');
    }, ms || 4200);
  }

  /* ---------- modal ---------- */
  function openModal(html, classeExtra) {
    $modal.innerHTML = '<div class="modal-caixa">' + html + '</div>';
    $modal.className = 'modal aberto' +
      (classeExtra ? ' ' + classeExtra : '');
  }
  function closeModal() {
    stopScanner();
    ui.conviteAberto = false;
    ui.curingaPopup = null; /* fechar sem OK: rascunho descartado */
    $modal.className = 'modal';
    $modal.innerHTML = '';
  }
  $modal.addEventListener('click', function (ev) {
    if (ev.target === $modal) closeModal(); // tocar fora fecha
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (ui.vencedorEl && ui.vencedorPronta) fecharVencedor();
    else if ($modal.classList.contains('aberto')) closeModal();
    else if (ui.evidenciaUid) {
      ui.evidenciaUid = null;
      render();
    }
  });
  /* Tamanho da tela: a MESA acompanha a área visível de fato
     (visualViewport): no Safari do iPhone a barra de endereço
     come parte da altura; sem isso a mesa rolava e o conteúdo
     ficava abaixo da dobra. --altura-visivel atualiza a cada
     mudança da barra. (A borda laranja da vez saiu na v20: não
     acertava o entorno da tela no aparelho dele.) */
  function ajustarTelaVisivel() {
    var vv = window.visualViewport;
    var altura = vv ? vv.height : window.innerHeight;
    document.documentElement.style.setProperty(
      '--altura-visivel', altura + 'px');
  }
  var telaVisivelRaf = 0;
  function aoMudarTelaVisivel() {
    ajustarTelaVisivel();
    /* barra do Safari aparecendo/sumindo muda a altura útil sem
       disparar resize da janela: redesenha a mesa uma vez por
       quadro pra ela ocupar a tela nova (render já se protege
       no meio de arrasto) */
    if (telaVisivelRaf) return;
    telaVisivelRaf = requestAnimationFrame(function () {
      telaVisivelRaf = 0;
      if (ui.role && ui.view && ui.view.phase !== 'lobby') render();
    });
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize',
      aoMudarTelaVisivel);
    window.visualViewport.addEventListener('scroll',
      ajustarTelaVisivel);
  }
  window.addEventListener('orientationchange', ajustarTelaVisivel);
  ajustarTelaVisivel();
  window.addEventListener('resize', function () {
    ajustarTelaVisivel();
    /* o leque depende da largura da tela: redesenha a mesa */
    if (ui.role && ui.view && ui.view.phase !== 'lobby') render();
  });

  function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    navigator.wakeLock.request('screen').then(function (lock) {
      ui.wakeLock = lock;
    }).catch(function () { /* sem suporte/permissão: segue sem */ });
  }

  /* Atualização automática: ao abrir, e ao voltar para a tela (no
     máximo uma vez por minuto), busca o index.html sem cache e
     compara a versão publicada (?v=N dos arquivos) com a que está
     rodando. Havendo mais nova: na tela inicial ou na sala de espera
     recarrega uma vez já na versão nova; no meio de uma partida NÃO
     recarrega — só avisa uma vez. Anti-loop via sessionStorage. */
  var atualizacaoUltimaChecagem = 0;
  var atualizacaoAvisada = 0;
  function emPartidaRolando() {
    return !!(ui.role && ui.view && ui.view.phase !== 'lobby');
  }
  function verificarAtualizacao(forcar) {
    var agora = Date.now();
    if (!forcar && agora - atualizacaoUltimaChecagem < 60000) return;
    if (typeof fetch !== 'function') return;
    atualizacaoUltimaChecagem = agora;
    fetch('index.html?verificar=' + agora, { cache: 'no-store' })
      .then(function (r) { return r && r.ok ? r.text() : null; })
      .then(function (html) {
        if (!html) return;
        var m = String(html).match(/app\.js\?v=(\d+)/) ||
          String(html).match(/styles\.css\?v=(\d+)/);
        if (!m) return;
        var publicada = Number(m[1]);
        if (!(publicada > VERSAO_ATUAL)) return;
        if (emPartidaRolando()) {
          if (atualizacaoAvisada !== publicada) {
            atualizacaoAvisada = publicada;
            toast('Há uma versão nova do jogo. Ela entra sozinha ' +
              'na próxima abertura fora da partida.', 6000);
          }
          return;
        }
        var tentada = null;
        try {
          tentada = sessionStorage.getItem('pipoca-atualizacao-tentada');
        } catch (e) { /* sem sessionStorage */ }
        if (tentada === String(publicada)) return;
        try {
          sessionStorage.setItem('pipoca-atualizacao-tentada',
            String(publicada));
        } catch (e) { /* ok */ }
        location.replace(location.pathname + '?v=' + publicada +
          location.hash);
      })
      .catch(function () { /* sem internet: segue na versão atual */ });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (ui.role) requestWakeLock();
    republicarCodigoComFrequencia(ui.relay, 30000);
    verificarAtualizacao(false);
  });

  /* ---------- nome e cor antes de entrar ---------- */
  function myName() {
    var el = document.getElementById('nome');
    var name = el ? el.value
      : (ui.nomeDigitado != null ? ui.nomeDigitado
          : (localStorage.getItem('pipoca-nome') || ''));
    return String(name || '').trim().slice(0, 30);
  }
  function saveName() {
    var n = myName();
    if (n) {
      try { localStorage.setItem('pipoca-nome', n); } catch (e) { /* ok */ }
    }
    return n;
  }
  function nomePreenchido(nome) {
    return !!String(nome != null ? nome : myName()).trim();
  }
  /* Sem nome, Criar/Entrar/Ler QR Code ficam cinza (aria-disabled,
     continuam tocáveis): tocar avisa "Preencha seu nome para entrar"
     uma vez e foca o campo do nome, sem executar a ação. */
  function avisarFaltaNome() {
    toast('Preencha seu nome para entrar');
    var aviso = document.getElementById('aviso-nome');
    if (aviso) {
      aviso.classList.remove('brilha');
      void aviso.offsetWidth;
      aviso.classList.add('brilha');
    }
    var campo = document.getElementById('nome');
    if (campo) campo.focus();
  }
  function attrsExigeNome() {
    return nomePreenchido() ? '' : ' aria-disabled="true" data-exige-nome';
  }
  function atualizarBotoesNome() {
    var ok = nomePreenchido();
    Array.prototype.forEach.call(
      document.querySelectorAll('[data-exige-nome],[data-criar-sala],' +
        '[data-entrar-sala],[data-ler-qr]'),
      function (btn) {
        btn.classList.toggle('cinza-sem-nome', !ok);
        if (ok) {
          btn.removeAttribute('aria-disabled');
          btn.removeAttribute('data-exige-nome');
        } else {
          btn.setAttribute('aria-disabled', 'true');
          btn.setAttribute('data-exige-nome', '');
        }
      });
    var aviso = document.getElementById('aviso-nome');
    if (aviso) aviso.classList.toggle('oculta', ok);
    atualizarBotaoEntrarCodigo();
  }
  function codigoCompleto(texto) {
    return !!normalizeRoomCode(texto);
  }
  function atualizarBotaoEntrarCodigo() {
    var btn = document.querySelector('[data-action="entrar-com-codigo"]');
    if (!btn) return;
    /* Entrar só habilita com o código completo (e nome preenchido) */
    btn.disabled = !(nomePreenchido() &&
      codigoCompleto(ui.codigoDigitado));
    btn.classList.toggle('cinza-sem-nome', !nomePreenchido());
  }
  /* cor que vale ao criar/entrar: a escolhida manualmente, senão o
     padrão do nome, senão azul */
  function corParaEntrar() {
    if (ui.corInicialManual && corValida(ui.corInicial)) {
      return ui.corInicial;
    }
    return DEFAULT_PLAYER_COLORS[normalizePlayerName(myName())] || 'azul';
  }
  function colorDotHtml(p, view) {
    var info = playerColorInfo(p.color);
    if (view && p.id === view.youId) {
      return '<button type="button" class="cor-bolinha tocavel" ' +
        'style="background-color:' + info.hex +
        '" data-action="escolher-cor" aria-label="Sua cor: ' +
        esc(info.name) + '. Toque para trocar" title="Sua cor: ' +
        esc(info.name) + ' — toque para trocar"></button>';
    }
    return '<span class="cor-bolinha" style="background-color:' +
      info.hex + '" title="' + esc(p.name) + ': ' + esc(info.name) +
      '"></span>';
  }
  function openColorPicker() {
    if (ui.view && ui.role) {
      var me = ui.view.players.filter(function (p) {
        return p.id === ui.view.youId;
      })[0];
      var opcoes = PLAYER_COLORS.map(function (c) {
        var dono = ui.view.players.filter(function (p) {
          return p.color === c.id;
        })[0];
        var atual = dono && me && dono.id === me.id;
        var sub = atual ? 'sua cor'
          : dono ? nomeDeHtml(dono) + ' · trocar' : 'livre';
        return '<button type="button" class="cor-opcao' +
          (atual ? ' atual' : '') + '" data-action="trocar-cor" ' +
          'data-cor="' + c.id + '" aria-label="' + esc(c.name) +
          (atual ? ' (sua cor)'
            : dono ? ' (de ' + esc(dono.name) + ', trocar)' : '') + '">' +
          '<span class="cor-bolinha grande" style="background-color:' +
          c.hex + '"></span><span class="cor-opcao-nome">' +
          esc(c.name) + (atual ? ' ✓' : '') + '</span>' +
          '<span class="cor-opcao-sub">' + sub + '</span></button>';
      }).join('');
      openModal('<h2>Sua cor</h2>' +
        '<p class="legenda">Toque numa cor. Se for de outra pessoa, ' +
        'vocês trocam.</p>' +
        '<div class="cores-grade">' + opcoes + '</div>' +
        '<button class="botao fantasma" data-action="fechar-modal">' +
        'Fechar</button>');
      return;
    }
    var atualId = corParaEntrar();
    var opcoesInicio = PLAYER_COLORS.map(function (c) {
      var atual = c.id === atualId;
      return '<button type="button" class="cor-opcao' +
        (atual ? ' atual' : '') + '" data-action="cor-inicial" ' +
        'data-cor="' + c.id + '" aria-label="' + esc(c.name) +
        (atual ? ' (sua cor)' : '') + '">' +
        '<span class="cor-bolinha grande" style="background-color:' +
        c.hex + '"></span><span class="cor-opcao-nome">' + esc(c.name) +
        (atual ? ' ✓' : '') + '</span></button>';
    }).join('');
    openModal('<h2>Sua cor</h2>' +
      '<div class="cores-grade">' + opcoesInicio + '</div>' +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Fechar</button>');
  }

  /* ---------- cartas na tela ----------
   * Imagens de cards-data.js (PIPOCA_CARTAS): carta em pé e inteira,
   * sem escurecer a metade de baixo e sem selo de nível — a cor de
   * cada metade já diz o nível (como na prévia aprovada). Frente em
   * 0°/180° e verso em 0°/180°, conforme o nível. Sem as imagens, a
   * carta vira um bloco com os valores — o jogo continua jogável. */
  function cartasImg() {
    return global.PIPOCA_CARTAS || null;
  }
  function cartaSrc(card) {
    var dados = cartasImg();
    if (!dados || !dados.deck || !dados.deck[card.idx]) return null;
    return card.nivel <= 2 ? dados.deck[card.idx].frente
      : dados.deck[card.idx].verso;
  }
  function cartaGirada(card) {
    return card.nivel === 2 || card.nivel === 4;
  }
  function cartaRotulo(card, declared) {
    var v = cardValues(card.idx);
    if (card.nivel === 1) return 'Pipoca ' + v.n1;
    if (card.nivel === 2) return 'Pipoca ' + v.n2;
    if (card.nivel === 3) {
      return 'Pipoca ' + v.n3[0] + ' ou ' + v.n3[1] +
        (declared != null ? ', declarada ' + declared : '');
    }
    return 'Curinga' +
      (declared != null ? ', declarado ' + declared : '');
  }
  /* opts: {classe, declared, selecionada, acao, extraAttrs,
     extraHtml} */
  function cartaHtml(card, opts) {
    opts = opts || {};
    var src = cartaSrc(card);
    var v = cardValues(card.idx);
    var check = opts.selecionada
      ? '<span class="carta-check" aria-hidden="true">✓</span>' : '';
    var miolo = src
      ? '<img class="carta-img' + (cartaGirada(card) ? ' girada' : '') +
        '" src="' + src + '" alt="" draggable="false">'
      : '<span class="carta-sem-img">' +
        (card.nivel === 1 ? v.n1
          : card.nivel === 2 ? v.n2
          : card.nivel === 3 ? v.n3[0] + ' · ' + v.n3[1] : '?') +
        '</span>';
    var tag = opts.acao ? 'button' : 'div';
    return '<' + tag + (opts.acao
        ? ' type="button" data-action="' + opts.acao + '"'
        : '') +
      ' class="carta' + (opts.classe ? ' ' + opts.classe : '') +
      (opts.selecionada ? ' selecionada' : '') +
      '" data-uid="' + esc(card.uid) + '"' +
      (opts.extraAttrs || '') +
      ' aria-label="' + esc(cartaRotulo(card, opts.declared)) + '">' +
      miolo + check + (opts.extraHtml || '') + '</' + tag + '>';
  }
  /* ---------- QR: mostrar e ler ---------- */
  function drawQr(canvas, text) {
    var qr = null;
    ['M', 'L'].forEach(function (level) {
      if (qr) return;
      try {
        var q = global.qrcode(0, level);
        q.addData(text);
        q.make();
        qr = q;
      } catch (e) { /* tenta correção menor */ }
    });
    if (!qr) throw new Error('Código grande demais para QR Code.');
    var count = qr.getModuleCount();
    var quiet = 4;
    var scale = Math.max(3, Math.floor(440 / (count + quiet * 2)));
    var size = (count + quiet * 2) * scale;
    canvas.width = size; canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var r = 0; r < count; r++) {
      for (var c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale,
            scale, scale);
        }
      }
    }
  }
  function showQr(text) {
    var canvas = document.getElementById('qr-canvas');
    if (canvas) {
      try { drawQr(canvas, text); }
      catch (e) { canvas.style.display = 'none'; toast(e.message); }
    }
  }
  function stopScanner() {
    if (!ui.scanner) return;
    clearInterval(ui.scanner.timer);
    ui.scanner.stream.getTracks().forEach(function (t) { t.stop(); });
    ui.scanner = null;
  }
  function openScanner(onResult, onCancel) {
    openModal('<h2>Ler QR Code</h2>' +
      '<p class="legenda">Aponte a câmera para o QR Code no outro ' +
      'dispositivo.</p>' +
      '<video id="scanner-video" class="scanner" playsinline muted>' +
      '</video>' +
      '<button class="botao secundario" ' +
      'data-action="scanner-cancelar">Cancelar</button>');
    var video = document.getElementById('scanner-video');
    var cancelBtn = $modal.querySelector(
      '[data-action="scanner-cancelar"]');
    cancelBtn.addEventListener('click', function () {
      stopScanner(); onCancel();
    });
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      openModal('<h2>Câmera indisponível</h2><p class="legenda">Este ' +
        'navegador não liberou a câmera. Entre com o código de 3 ' +
        'letras.</p>' +
        '<button class="botao" id="scanner-voltar">Voltar</button>');
      document.getElementById('scanner-voltar')
        .addEventListener('click', onCancel);
      return;
    }
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } }, audio: false
    }).then(function (stream) {
      video.srcObject = stream;
      video.play();
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext('2d', { willReadFrequently: true });
      var timer = setInterval(function () {
        if (video.readyState < 2 || !video.videoWidth) return;
        var escala = Math.min(1, 1280 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * escala);
        canvas.height = Math.round(video.videoHeight * escala);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        var found = global.jsQR
          ? global.jsQR(img.data, img.width, img.height) : null;
        var texto = found && found.data ? found.data.trim() : '';
        if (/entrar=[0-9]+\./.test(texto)) {
          stopScanner();
          onResult(texto);
        }
      }, 220);
      ui.scanner = { stream: stream, timer: timer };
    }).catch(function () {
      openModal('<h2>Câmera não liberada</h2><p class="legenda">Não ' +
        'consegui usar a câmera (permissão negada ou indisponível). ' +
        'Sem problema: entre com o código de 3 letras.</p>' +
        '<button class="botao" id="scanner-voltar">Voltar</button>');
      document.getElementById('scanner-voltar')
        .addEventListener('click', onCancel);
    });
  }

  /* ---------- partida replicada: estado, persistência, presença --- */
  function presenceMap() {
    var map = {};
    if (ui.myId) map[ui.myId] = true;
    if (ui.peer) {
      var now = Date.now();
      Object.keys(ui.peer.presence).forEach(function (id) {
        var p = ui.peer.presence[id];
        if (!p.offline && now - p.last < 15000) map[id] = true;
      });
    }
    return map;
  }
  function refreshView() {
    if (ui.peer && ui.peer.state && ui.myId &&
        findPlayer(ui.peer.state, ui.myId)) {
      ui.state = ui.peer.state;
      ui.view = viewFor(ui.peer.state, ui.myId, presenceMap());
      /* seleção só vale para cartas que continuam dentro */
      if (ui.view.you) {
        var dentroUids = {};
        ui.view.you.dentro.forEach(function (c) {
          dentroUids[c.uid] = true;
        });
        ui.selecionadas = ui.selecionadas.filter(function (s) {
          return dentroUids[s.uid];
        });
        if (ui.evidenciaUid && !dentroUids[ui.evidenciaUid]) {
          ui.evidenciaUid = null;
        }
        if (!ui.view.you.fora.length) ui.foraAberta = false;
        if (ui.voltouUid && !dentroUids[ui.voltouUid]) {
          ui.voltouUid = null;
        }
      }
    }
  }
  function persistGame() {
    if (!ui.peer || !ui.peer.state || !ui.peer.joined || !ui.relay) return;
    try {
      localStorage.setItem('pipoca-partida-v1', JSON.stringify({
        state: sanitizeState(ui.peer.state),
        myId: ui.myId,
        peerId: ui.relay.peerId,
        secret: bytesToB64url(ui.relay.secret),
        brokerIndex: ui.relay.brokerIndex,
        roomCode: ui.relay.roomCode || null,
        roomCodeTs: ui.relay.roomCodeTs || 0,
        name: ui.peer.name
      }));
    } catch (e) { /* armazenamento cheio/indisponível */ }
  }
  function savedGame() {
    try {
      var raw = localStorage.getItem('pipoca-partida-v1');
      var saved = raw ? JSON.parse(raw) : null;
      return saved && saved.state && saved.state.players &&
        saved.state.players.length && saved.secret ? saved : null;
    } catch (e) { return null; }
  }
  function apagarPartidaSalva() {
    try { localStorage.removeItem('pipoca-partida-v1'); }
    catch (e) { /* ok */ }
  }
  function onPeerChange(state, cause) {
    ui.state = state;
    if (ui.relay && ui.relay.joining && cause.kind === 'snapshot') {
      decidirEntrada();
    }
    refreshView();
    if (cause.kind === 'action' && cause.action &&
        cause.action.type === 'addPlayer' && cause.actor !== ui.myId) {
      var np = findPlayer(state, cause.actor);
      if (np) {
        toastHtml(nomeCorToastHtml(np.name, np.color) +
          ' entrou na sala!');
      }
    }
    registrarVoltou(state, cause);
    atualizarUltimaAcao(state, cause);
    anunciarEvento(state, cause);
    persistGame();
    if (ui.view) render();
  }
  function doAction(action) {
    if (!ui.peer || !ui.peer.state || !ui.peer.joined) {
      toast('Ainda sincronizando com a sala…');
      return false;
    }
    var result = ui.peer.doAction(action);
    if (!result.ok) { toast(result.error); return false; }
    refreshView();
    render();
    return true;
  }

  /* Carta que voltou de fora ao passar: borda laranja escuro
     pulsante por 30 segundos, depois some sozinha. */
  function registrarVoltou(state, cause) {
    var ev = state.lastEvent;
    if (cause.kind !== 'action') {
      ui.voltouSeq = state.seq; // reconectar não marca passe antigo
      return;
    }
    if (ev && ev.kind === 'play' && ev.superouId === ui.myId &&
        ev.estouradas && state.seq !== ui.voltouSeq) {
      /* formação superada: as cartas recolhidas voltam pra dentro
         (N3 vira curinga N4 e VOLTA pra mão; só sai de vez quem
         já estava no N4). Borda laranja escuro por 30s em cada
         uma que voltou, pra ele achar a que virou curinga no
         leque — ela volta pro fim e pode ficar coberta pelas
         outras que voltaram depois. */
      ui.voltouSeq = state.seq;
      ui.voltouUids = {};
      ev.estouradas.forEach(function (e) {
        if (!e.saiu) ui.voltouUids[e.uid] = true;
      });
      ui.voltouAte = Date.now() + 30000;
      setTimeout(function () {
        if (Date.now() >= ui.voltouAte) {
          ui.voltouUids = {};
          document.querySelectorAll('.carta.voltou')
            .forEach(function (el) {
              el.classList.remove('voltou');
            });
        }
      }, 30100);
    }
    if (ev && ev.kind === 'pass' && ev.actorId === ui.myId &&
        ev.voltouUid && state.seq !== ui.voltouSeq) {
      ui.voltouSeq = state.seq;
      ui.voltouUid = ev.voltouUid;
      ui.voltouAte = Date.now() + 30000;
      setTimeout(function () {
        if (ui.voltouUid === ev.voltouUid &&
            Date.now() >= ui.voltouAte) {
          ui.voltouUid = null;
          var el = document.querySelector(
            '.carta.voltou[data-uid="' + ev.voltouUid + '"]');
          if (el) el.classList.remove('voltou');
        }
      }, 30100);
    }
  }
  function limparVoltou() {
    ui.voltouUid = null; ui.voltouUids = {}; ui.voltouAte = 0;
  }
  function formacaoEventoTexto(f) {
    if (!f) return '';
    if (f.cat === 1) return 'carta ' + f.valor;
    if (f.cat === 2) return 'sequência ' + (f.valor - 1) + '–' + f.valor;
    if (f.cat === 3) {
      return 'sequência ' + (f.valor - 2) + '–' + (f.valor - 1) +
        '–' + f.valor;
    }
    if (f.cat === 4) return 'par de ' + f.valor;
    return 'trinca de ' + f.valor;
  }
  /* Faixa da última ação (como no Sea Salt): só jogada, passe,
     sorteio, nova rodada e vitória trocam a faixa — reorganizar a
     mão ou trocar de cor não apaga o que aconteceu. */
  function atualizarUltimaAcao(state, cause) {
    var ev = state.lastEvent;
    if (!ev || !ui.view) return;
    var view = ui.view;
    function quem(id) {
      return id === ui.myId
        ? nomeCorHtml('Você', corDoJogador(view, id))
        : nomeIdHtml(view, id);
    }
    if (ev.kind === 'play') {
      ui.ultimaAcaoHtml = quem(ev.actorId) + ' jogou ' +
        esc(formacaoEventoTexto(ev.formacao)) +
        (ev.vitoria ? ' e ganhou a rodada ★'
          : ev.insuperavel ? ' e ganhou a disputa' : '');
    } else if (ev.kind === 'pass') {
      ui.ultimaAcaoHtml = quem(ev.actorId) + ' passou';
    } else if (ev.kind === 'sorteio') {
      ui.ultimaAcaoHtml = 'Sorteio: ' + quem(ev.starterId) + ' começa';
    } else if (ev.kind === 'novaRodada') {
      ui.ultimaAcaoHtml = quem(ev.starterId) + ' abre a rodada ' +
        ev.round;
    }
  }
  /* Avisos e animação do que acabou de acontecer, uma vez por ação
     (state.seq): sorteio informado a todos, formação superada com
     estouro girando/virando as cartas de quem recolheu, passe e
     vitória. Reconectar com estado já conhecido não repete. */
  function anunciarEvento(state, cause) {
    if (!ui.view || state.seq === ui.ultimoEventoSeq) return;
    var primeira = ui.ultimoEventoSeq === -1;
    ui.ultimoEventoSeq = state.seq;
    if (primeira && cause.kind !== 'action') return;
    var ev = ui.view.lastEvent;
    if (!ev) return;
    var view = ui.view;
    /* Fim da partida (2ª estrela): a panela de pressão estoura
       para TODOS — quem jogou e quem recebeu a jogada. Só na
       ação ao vivo que encerrou: reconectar/entrar com a partida
       já encerrada (snapshot) não repete a animação. */
    if (cause.kind === 'action' && ev.kind === 'play' &&
        ev.vitoria && view.phase === 'matchEnd' &&
        view.matchWinnerId === ev.actorId) {
      esconderEstouro();
      mostrarVencedor(nomeDoJogador(view, ev.actorId), state.seq);
    }
    if (ev.kind === 'sorteio') {
      toastHtml('Sorteio: ' + nomeCorToastHtml(
        nomeDoJogador(view, ev.starterId),
        corDoJogador(view, ev.starterId)) + ' começa!', 5000);
    } else if (ev.kind === 'novaRodada') {
      toastHtml('Rodada ' + ev.round + ': ' + nomeCorToastHtml(
        nomeDoJogador(view, ev.starterId),
        corDoJogador(view, ev.starterId)) + ' abre.', 4000);
    } else if (ev.kind === 'play') {
      if (ev.superouId === ui.myId && ev.estouradas &&
          ev.estouradas.length) {
        animarEstouro(ev.estouradas);
      }
      if (ev.insuperavel && !ev.vitoria) {
        /* todos veem a jogada e a declaração; quem perdeu só
           faz a ação de passar (Passar piscando, escolha da
           carta de fora que volta abrindo sozinha) */
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) + ' jogou ' +
          esc(formacaoEventoTexto(ev.formacao)) +
          ' — formação insuperável, ganhou a disputa!' +
          (view.currentId === ui.myId
            ? ' Você passa.' : ''), 4200);
      } else if (ev.superouId && ev.actorId !== ui.myId) {
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) + ' superou a formação de ' +
          nomeCorToastHtml(nomeDoJogador(view, ev.superouId),
            corDoJogador(view, ev.superouId)) + '.', 3500);
      }
      if (ev.vitoria && ev.actorId !== ui.myId &&
          view.phase !== 'matchEnd') {
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) +
          ' ficou sem Pipoca dentro e venceu a rodada!', 5000);
      }
    } else if (ev.kind === 'pass' && ev.actorId !== ui.myId) {
      toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
        corDoJogador(view, ev.actorId)) + ' passou.', 3000);
    } else if (ev.kind === 'pass' && ev.voltouUid) {
      /* carta de fora voltou no mesmo nível: NÃO estoura, sem
         animação de Evoluiu/Estourou — e apaga qualquer animação
         de estouro anterior ainda na tela pra não parecer que
         foi a carta que voltou que evoluiu */
      esconderEstouro();
    } else if (ev.kind === 'pass' && ev.estourou) {
      animarEstouro([ev.estourou]);
    }
  }
  function nomeDoJogador(view, id) {
    var p = view.players.filter(function (x) { return x.id === id; })[0];
    return p ? p.name : '?';
  }
  function corDoJogador(view, id) {
    var p = view.players.filter(function (x) { return x.id === id; })[0];
    return p ? p.color : 'azul';
  }
  /* Rótulo da animação, na frente de cada carta: subiu de nível sem
     virar curinga é "Evoluiu"; só virou curinga (chegou ao Nível 4)
     — ou já era curinga e saiu de vez — é "Estourou". */
  function rotuloEstouro(e) {
    return e && (e.para === 4 || e.saiu) ? 'Estourou' : 'Evoluiu';
  }
  /* Animação de estouro: a carta gira 180° (N1→N2, N3→N4) ou vira a
     face (N2→N3); estourou no N4, ela sai de vez. Mostra a carta no
     nível de antes, anima, e troca para o nível novo no meio. Cada
     carta leva o seu rótulo (Evoluiu/Estourou) na frente dela. */
  function esconderEstouro() {
    var caixa = document.getElementById('estouro-animacao');
    if (!caixa) return;
    clearTimeout(caixa._timer);
    caixa.classList.remove('show');
    caixa.innerHTML = '';
  }
  function animarEstouro(estouradas) {
    if (!estouradas || !estouradas.length) return;
    var caixa = document.getElementById('estouro-animacao');
    if (!caixa) {
      caixa = document.createElement('div');
      caixa.id = 'estouro-animacao';
      caixa.className = 'estouro-animacao';
      document.body.appendChild(caixa);
    }
    caixa.innerHTML =
      '<div class="estouro-cartas">' + estouradas.map(function (e) {
        var rotulo = rotuloEstouro(e);
        return '<div class="estouro-item">' +
          cartaHtml({ uid: e.uid, deck: e.deck, idx: e.idx,
            nivel: e.de }, { classe: 'estourando' +
              (e.de === 2 ? ' virando' : ' girando') }) +
          '<div class="estouro-rotulo ' +
            (rotulo === 'Estourou' ? 'estourou' : 'evoluiu') + '">' +
            rotulo + '</div></div>';
      }).join('') + '</div>' +
      (estouradas.some(function (e) {
          return e.para === 4 && !e.saiu;
        })
        ? '<div class="estouro-sub">Virou curinga: voltou ' +
          'para dentro da sua Panela.</div>' : '') +
      (estouradas.some(function (e) { return e.saiu; })
        ? '<div class="estouro-sub">Já era curinga: ' +
          'saiu de vez.</div>' : '');
    caixa.classList.remove('show');
    void caixa.offsetWidth;
    caixa.classList.add('show');
    setTimeout(function () {
      /* meio da animação: troca para o nível novo */
      var els = caixa.querySelectorAll('.carta.estourando');
      Array.prototype.forEach.call(els, function (el, i) {
        var e = estouradas[i];
        if (!e || e.saiu) {
          if (el) el.classList.add('saiu');
          return;
        }
        var nova = { uid: e.uid, deck: e.deck, idx: e.idx,
          nivel: e.para };
        var tmp = document.createElement('div');
        tmp.innerHTML = cartaHtml(nova, { classe: 'estourando' });
        el.innerHTML = tmp.firstChild.innerHTML;
        el.setAttribute('aria-label', cartaRotulo(nova));
      });
    }, 450);
    clearTimeout(caixa._timer);
    caixa._timer = setTimeout(function () {
      caixa.classList.remove('show');
    }, 1900);
  }

  /* ---------- animação de vencedor (fim da partida) ----------
     Como na prévia aprovada (preview-vencedor.html): a panela de
     pressão treme, entreabre e sai pipoca + uma estrela que fica
     no topo; abre mais, mais pipoca + a outra estrela; explosão
     final com pipocas cobrindo a tela e confetes; aí aparece só
     "NOME venceu a partida!", centralizado no centro dos raios,
     com as estrelas próximas do nome. Sem legendas nem títulos.
     As pipocas são as do logo (recorte embutido): três grudadas
     no corpo da panela, a do meio à frente, transbordando na
     boca e nas que estouram e caem. Nó persistente fora da mesa: redesenho
     (presença, barra do Safari) não reinicia nem apaga a cena.
     Tocar só fecha depois que o nome apareceu. */
  /* pipocas do logo de Alexandre, recortadas com fundo
     transparente (duas variantes, como na prévia) */
  var PIPOCAS_LOGO = [
    'data:image/webp;base64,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',
    'data:image/webp;base64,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'
  ];
  function vencedorPanelaSvg() {
    return '<svg class="vencedor-panela" viewBox="0 0 560 380" ' +
      'role="img" aria-label="Panela de pressão prateada com ' +
      'pipocas desenhadas">' +
      '<defs>' +
      '<linearGradient id="vencedor-corpo" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0" stop-color="#747b86"/>' +
      '<stop offset=".16" stop-color="#c8ced8"/>' +
      '<stop offset=".38" stop-color="#f7f9fc"/>' +
      '<stop offset=".62" stop-color="#d9dee7"/>' +
      '<stop offset=".84" stop-color="#9ba2ae"/>' +
      '<stop offset="1" stop-color="#666d78"/></linearGradient>' +
      '<linearGradient id="vencedor-tampa-grad" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0" stop-color="#5f6671"/>' +
      '<stop offset=".24" stop-color="#c3c9d4"/>' +
      '<stop offset=".5" stop-color="#f4f6fa"/>' +
      '<stop offset=".78" stop-color="#aeb5c1"/>' +
      '<stop offset="1" stop-color="#565d68"/></linearGradient>' +
      '</defs>' +
      '<ellipse cx="252" cy="352" rx="158" ry="17" ' +
      'fill="rgba(0,0,0,.5)"/>' +
      '<g class="vencedor-vapor" fill="#f8e8cf">' +
      '<circle cx="238" cy="78" r="8" opacity=".55"/>' +
      '<circle cx="254" cy="58" r="11" opacity=".45"/>' +
      '<circle cx="240" cy="36" r="14" opacity=".35"/>' +
      '<circle cx="262" cy="14" r="17" opacity=".25"/>' +
      '<circle cx="226" cy="52" r="7" opacity=".4"/>' +
      '<circle cx="270" cy="40" r="8" opacity=".3"/></g>' +
      '<rect x="374" y="166" width="176" height="27" rx="13.5" ' +
      'fill="#17191d"/>' +
      '<rect x="374" y="166" width="176" height="9" rx="4.5" ' +
      'fill="#343943"/>' +
      '<path d="M126 176 q-48 2 -46 31 q2 27 48 27" fill="none" ' +
      'stroke="#17191d" stroke-width="17" stroke-linecap="round"/>' +
      '<path d="M124 170 q-42 3 -40 29" fill="none" ' +
      'stroke="#3a404a" stroke-width="5" stroke-linecap="round"/>' +
      '<g class="vencedor-pipocas-dentro">' +
      '<image href="' + PIPOCAS_LOGO[1] + '" x="132" y="104" ' +
      'width="72" height="65" transform="rotate(-14 168 136)"/>' +
      '<image href="' + PIPOCAS_LOGO[0] + '" x="186" y="88" ' +
      'width="82" height="69" transform="rotate(7 227 122)"/>' +
      '<image href="' + PIPOCAS_LOGO[1] + '" x="248" y="92" ' +
      'width="78" height="70" transform="rotate(-6 287 127)"/>' +
      '<image href="' + PIPOCAS_LOGO[0] + '" x="306" y="106" ' +
      'width="68" height="57" transform="rotate(13 340 134)"/>' +
      '<image href="' + PIPOCAS_LOGO[1] + '" x="214" y="112" ' +
      'width="74" height="67" transform="rotate(3 251 145)"/>' +
      '</g>' +
      '<path d="M122 158 L378 158 L360 318 Q356 346 322 346 ' +
      'L178 346 Q144 346 140 318 Z" fill="url(#vencedor-corpo)"/>' +
      '<path d="M122 158 L378 158 L374 190 L126 190 Z" ' +
      'fill="rgba(255,255,255,.34)"/>' +
      '<ellipse cx="250" cy="159" rx="130" ry="14" fill="#4b515b"/>' +
      '<ellipse cx="250" cy="156" rx="119" ry="11" fill="#252a31"/>' +
      /* três pipocas do logo direto no corpo, sem borda:
         grudadas, a do meio por último, à frente sobrepondo
         as duas de trás */
      '<image href="' + PIPOCAS_LOGO[1] + '" x="168" y="198" ' +
      'width="104" height="94" transform="rotate(-11 220 245)"/>' +
      '<image href="' + PIPOCAS_LOGO[0] + '" x="232" y="204" ' +
      'width="100" height="84" transform="rotate(9 282 246)"/>' +
      '<image href="' + PIPOCAS_LOGO[1] + '" x="198" y="232" ' +
      'width="106" height="95" transform="rotate(-3 251 280)"/>' +
      '<g class="vencedor-tampa">' +
      '<rect x="372" y="143" width="150" height="24" rx="12" ' +
      'fill="#17191d"/>' +
      '<rect x="372" y="143" width="150" height="8" rx="4" ' +
      'fill="#343943"/>' +
      '<path d="M118 158 Q126 104 198 94 L302 94 Q374 104 382 158 ' +
      'Q250 176 118 158 Z" fill="url(#vencedor-tampa-grad)"/>' +
      '<rect x="114" y="150" width="272" height="17" rx="8.5" ' +
      'fill="#3d434d"/>' +
      '<rect x="124" y="152" width="252" height="5" rx="2.5" ' +
      'fill="#aeb5c1" opacity=".8"/>' +
      '<rect x="238" y="76" width="24" height="24" rx="5" ' +
      'fill="#2b2f36"/>' +
      '<rect x="232" y="58" width="36" height="24" rx="9" ' +
      'fill="#dc2626"/>' +
      '<rect x="238" y="62" width="24" height="7" rx="3.5" ' +
      'fill="#f87171"/>' +
      '<rect x="176" y="88" width="11" height="20" rx="5" ' +
      'fill="#3d434d"/>' +
      '<circle cx="181" cy="84" r="8" fill="#dc2626"/>' +
      '<circle cx="318" cy="112" r="7" fill="#3d434d"/>' +
      '</g></svg>';
  }
  function fecharVencedor() {
    ui.vencedorTimers.forEach(clearTimeout);
    ui.vencedorTimers = [];
    ui.vencedorPronta = false;
    if (ui.vencedorEl && ui.vencedorEl.parentNode) {
      ui.vencedorEl.parentNode.removeChild(ui.vencedorEl);
    }
    ui.vencedorEl = null;
  }
  function vencedorBoca(caixa) {
    var area = caixa.querySelector('.vencedor-panela-area');
    var palco = caixa.getBoundingClientRect();
    var rect = area.getBoundingClientRect();
    return {
      x: rect.left - palco.left + rect.width * 0.445,
      y: rect.top - palco.top + rect.height * 0.40
    };
  }
  function explodirPipocasVencedor(caixa, qtd) {
    var boca = vencedorBoca(caixa);
    var W = caixa.clientWidth, H = caixa.clientHeight;
    for (var i = 0; i < qtd; i++) {
      (function () {
        var el = document.createElement('div');
        el.className = 'vencedor-pipoca';
        var tam = 18 + Math.pow(Math.random(), 1.6) * 58;
        el.style.width = tam + 'px';
        el.style.height = tam + 'px';
        var img = document.createElement('img');
        img.src = PIPOCAS_LOGO[
          Math.floor(Math.random() * PIPOCAS_LOGO.length)];
        img.alt = '';
        if (Math.random() < 0.5) img.style.transform = 'scaleX(-1)';
        el.appendChild(img);
        caixa.appendChild(el);
        var ang = -Math.PI / 2 + (Math.random() - 0.5) * 2.05;
        var forca = H * (0.38 + Math.random() * 0.58);
        var picoX = boca.x + Math.cos(ang) * forca * 0.78;
        var picoY = Math.max(18, boca.y + Math.sin(ang) * forca);
        var fimX = Math.max(4, Math.min(W - tam - 4,
          picoX + (Math.random() - 0.5) * W * 0.38));
        var fimY = H - tam - Math.pow(Math.random(), 1.8) * H * 0.30;
        var giro = (Math.random() - 0.5) * 760;
        el.animate([
          { transform: 'translate(' + (boca.x - tam / 2) + 'px,' +
              (boca.y - tam / 2) + 'px) rotate(0deg) scale(.45)',
            opacity: 0, offset: 0 },
          { opacity: 1, offset: 0.07 },
          { transform: 'translate(' + (picoX - tam / 2) + 'px,' +
              (picoY - tam / 2) + 'px) rotate(' + giro * 0.55 +
              'deg) scale(1)', opacity: 1, offset: 0.4 },
          { transform: 'translate(' + (fimX - tam / 2) + 'px,' +
              (fimY - tam / 2) + 'px) rotate(' + giro +
              'deg) scale(1)', opacity: 1, offset: 0.9 },
          { transform: 'translate(' + (fimX - tam / 2) + 'px,' +
              (fimY - tam / 2 - 8) + 'px) rotate(' + (giro + 16) +
              'deg) scale(1)', opacity: 1, offset: 0.96 },
          { transform: 'translate(' + (fimX - tam / 2) + 'px,' +
              (fimY - tam / 2) + 'px) rotate(' + giro +
              'deg) scale(1)', opacity: 1, offset: 1 }
        ], { duration: 1450 + Math.random() * 1150,
          delay: Math.random() * 520,
          easing: 'cubic-bezier(.25,.6,.45,1)', fill: 'both' });
      })();
    }
  }
  function lancarEstrelaVencedor(caixa, el) {
    var boca = vencedorBoca(caixa);
    var palco = caixa.getBoundingClientRect();
    el.classList.add('saiu');
    var r = el.getBoundingClientRect();
    var dx = boca.x - (r.left - palco.left + r.width / 2);
    var dy = boca.y - (r.top - palco.top + r.height / 2);
    el.animate([
      { transform: 'translate(' + dx + 'px,' + dy +
          'px) rotate(-260deg) scale(.25)', opacity: 0 },
      { opacity: 1, offset: .12 },
      { transform: 'translate(' + dx * .35 + 'px,' +
          (dy * .55 - 70) + 'px) rotate(-90deg) scale(1.25)',
        opacity: 1, offset: .62 },
      { transform: 'translate(0,0) rotate(12deg) scale(1.12)',
        opacity: 1, offset: .86 },
      { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 }
    ], { duration: 1050, easing: 'cubic-bezier(.22,.75,.35,1)',
      fill: 'both' });
  }
  function choverConfetesVencedor(caixa) {
    var cores = ['#f59e0b', '#dc2626', '#fff3d6', '#facc15',
      '#ea580c', '#fde68a'];
    var W = caixa.clientWidth, H = caixa.clientHeight;
    for (var i = 0; i < 95; i++) {
      (function () {
        var el = document.createElement('div');
        el.className = 'vencedor-confete';
        var larg = 5 + Math.random() * 7;
        el.style.width = larg + 'px';
        el.style.height = (larg * (0.45 + Math.random() * 0.9)) + 'px';
        el.style.background =
          cores[Math.floor(Math.random() * cores.length)];
        caixa.appendChild(el);
        var x = Math.random() * W;
        var deriva = (Math.random() - 0.5) * W * 0.34;
        var giro = 360 + Math.random() * 900;
        el.animate([
          { transform: 'translate(' + x + 'px,-30px) rotate(0deg)',
            opacity: 0 },
          { opacity: 1, offset: 0.08 },
          { transform: 'translate(' + (x + deriva * 0.55) + 'px,' +
              H * 0.55 + 'px) rotate(' + giro * 0.6 + 'deg)',
            opacity: 1, offset: 0.58 },
          { transform: 'translate(' + (x + deriva) + 'px,' +
              (H + 34) + 'px) rotate(' + giro + 'deg)', opacity: 0.92 }
        ], { duration: 2600 + Math.random() * 2200,
          delay: Math.random() * 900,
          easing: 'cubic-bezier(.3,.55,.55,1)', fill: 'both' });
      })();
    }
  }
  function mostrarVencedor(nome, seq) {
    if (ui.vencedorEl && ui.vencedorSeq === seq) return;
    fecharVencedor();
    ui.vencedorSeq = seq;
    var caixa = document.createElement('div');
    caixa.id = 'vencedor-animacao';
    caixa.className = 'vencedor-animacao';
    caixa.setAttribute('role', 'dialog');
    caixa.setAttribute('aria-modal', 'true');
    caixa.setAttribute('aria-label', nome + ' venceu a partida!');
    caixa.tabIndex = -1;
    caixa.innerHTML =
      '<div class="vencedor-vinheta"></div>' +
      '<div class="vencedor-estrelas" aria-hidden="true">' +
      '<span class="vencedor-estrela"></span>' +
      '<span class="vencedor-estrela"></span></div>' +
      '<div class="vencedor-nome" aria-live="polite"><h2>' +
      esc(nome) + '<span>venceu a partida!</span></h2></div>' +
      '<div class="vencedor-panela-area">' +
      vencedorPanelaSvg() + '</div>';
    document.body.appendChild(caixa);
    ui.vencedorEl = caixa;
    /* tocar só fecha depois que o nome apareceu */
    caixa.addEventListener('click', function () {
      if (ui.vencedorPronta) fecharVencedor();
    });
    try { caixa.focus({ preventScroll: true }); } catch (e) { /* ok */ }
    var estrelas = caixa.querySelectorAll('.vencedor-estrela');
    var reduzido = window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduzido) {
      /* movimento reduzido: direto ao resultado, sem etapas */
      caixa.classList.add('estourou', 'mostrar-vencedor');
      estrelas[0].classList.add('saiu');
      estrelas[1].classList.add('saiu');
      ui.vencedorPronta = true;
      return;
    }
    function depois(ms, fn) {
      ui.vencedorTimers.push(setTimeout(fn, ms));
    }
    function vibrar(padrao) {
      try {
        if (navigator.vibrate) navigator.vibrate(padrao);
      } catch (e) { /* aparelho sem vibração */ }
    }
    caixa.classList.add('esquentando');
    depois(2000, function () { caixa.classList.add('levantando'); });
    depois(2320, function () {
      caixa.classList.remove('levantando');
      caixa.classList.add('etapa');
      explodirPipocasVencedor(caixa, 28);
      vibrar(60);
    });
    depois(2620, function () {
      lancarEstrelaVencedor(caixa, estrelas[0]);
    });
    depois(3950, function () {
      caixa.classList.add('etapa2');
      explodirPipocasVencedor(caixa, 38);
      vibrar(60);
    });
    depois(4300, function () {
      lancarEstrelaVencedor(caixa, estrelas[1]);
    });
    depois(5650, function () {
      caixa.classList.remove('esquentando', 'etapa', 'etapa2');
      caixa.classList.add('estourou');
      explodirPipocasVencedor(caixa, 150);
      choverConfetesVencedor(caixa);
      vibrar([70, 40, 110]);
    });
    depois(6600, function () {
      caixa.classList.add('mostrar-vencedor');
      ui.vencedorPronta = true;
    });
  }

  /* ---------- transporte das mensagens (MQTT criptografado) ---------- */
  function statusConexaoAtual() {
    if (!ui.role || !ui.relay) return null;
    if (ui.relayStatus === 'conectado') {
      return { cls: 'ok', texto: 'Conectado' };
    }
    if (ui.relayStatus === 'falhou') {
      return { cls: 'ruim', texto: 'Sem conexão' };
    }
    return { cls: 'tentando', texto: 'Reconectando…' };
  }
  function atualizarBolinhaStatus() {
    var el = document.getElementById('status-bolinha');
    if (!el) return;
    var st = statusConexaoAtual();
    if (!st) {
      el.className = 'status-bolinha oculta';
      el.setAttribute('aria-label', '');
      return;
    }
    el.className = 'status-bolinha ' + st.cls;
    el.setAttribute('aria-label', 'Conexão: ' + st.texto);
    el.title = st.texto;
  }
  function setRelayStatus(status) {
    if (ui.relayStatus === status) { atualizarBolinhaStatus(); return; }
    ui.relayStatus = status;
    atualizarBolinhaStatus();
    if (status === 'falhou' && ui.relay && ui.relay.joining) {
      openModal('<h2>Não consegui conectar</h2>' +
        '<p class="legenda">Confira a internet deste dispositivo — ' +
        'continuo tentando de novo sozinho. Se não entrar, confira o ' +
        'código com quem está na sala.</p>' +
        '<button class="botao fantasma" ' +
        'data-action="cancelar-entrada-servidor">Cancelar</button>');
    }
    if (ui.role && ui.view) render();
  }

  /* Conecta no servidor preferido; quem cria pode cair para os
     próximos da lista (onlyPreferred=false). Quem entra usa só o
     servidor do convite, com reconexão automática. */
  function connectMqtt(preferredIndex, onlyPreferred, callbacks) {
    var order = [preferredIndex];
    if (!onlyPreferred) {
      BROKERS.forEach(function (_, i) {
        if (i !== preferredIndex) order.push(i);
      });
    }
    var controller = {
      client: null, brokerIndex: preferredIndex, connected: false,
      publish: function (topic, payload, opts) {
        if (controller.client) {
          try {
            controller.client.publish(topic, payload,
              opts || { qos: 1 });
          } catch (e) { /* reconexão cuida */ }
        }
      },
      close: function () {
        controller.closedByUs = true;
        if (controller.client) {
          try { controller.client.end(true); }
          catch (e) { /* já fechado */ }
        }
      }
    };
    var attemptPos = 0;
    function attempt() {
      if (controller.closedByUs) return;
      var idx = order[attemptPos];
      controller.brokerIndex = idx;
      setRelayStatus(controller.hadFailure && onlyPreferred ? 'falhou'
        : attemptPos === 0 && !controller.everConnected
          ? 'conectando' : 'reconectando');
      var client = global.mqtt.connect(BROKERS[idx], {
        clientId: 'pipoca-' + randomHex(8),
        clean: true, keepalive: 30, connectTimeout: 8000,
        reconnectPeriod: 0, resubscribe: true,
        protocolVersion: 4 // MQTT 3.1.1: mais compatível nos brokers
      });
      controller.client = client;
      var settled = false;
      var timer = setTimeout(function () { failover(); }, 9000);
      function failover() {
        if (settled || controller.closedByUs) return;
        settled = true;
        clearTimeout(timer);
        try { client.end(true); } catch (e) { /* ok */ }
        attemptPos++;
        if (attemptPos < order.length) attempt();
        else {
          controller.hadFailure = true;
          setRelayStatus('falhou');
          setTimeout(function () { attemptPos = 0; attempt(); }, 6000);
        }
      }
      client.on('connect', function () {
        if (controller.closedByUs) return;
        settled = true;
        clearTimeout(timer);
        controller.connected = true;
        controller.everConnected = true;
        controller.brokerIndex = idx;
        client.options.reconnectPeriod = 3000;
        setRelayStatus('conectado');
        callbacks.onConnect(controller);
      });
      client.on('reconnect', function () {
        setRelayStatus('reconectando');
      });
      client.on('close', function () {
        controller.connected = false;
        if (!controller.everConnected) failover();
        else if (!controller.closedByUs) setRelayStatus('reconectando');
      });
      client.on('error', function () {
        if (!controller.everConnected) failover();
      });
      client.on('message', function (topic, payload) {
        callbacks.onMessage(topic, payload.toString());
      });
    }
    attempt();
    return controller;
  }

  function relaySend(to, message) {
    var relay = ui.relay;
    if (!relay || !relay.mqtt || !relay.topics || !relay.key) return;
    if (message.type === 'presenca' && !relay.mqtt.connected) return;
    var from = relay.peerId + '/' + relay.session;
    var seq = ++relay.seq;
    relay.sendQueue = relay.sendQueue.then(function () {
      return encryptEnvelope(relay.key, from, to, seq, message);
    }).then(function (text) {
      relay.mqtt.publish(relay.topics.sala, text);
    }).catch(function () { /* próxima mensagem tenta de novo */ });
  }
  function relayReceive(topic, text) {
    var relay = ui.relay;
    if (!relay) return;
    relay.recvQueue = relay.recvQueue.then(function () {
      return decryptEnvelope(relay.key, text);
    }).then(function (env) {
      if (!env || ui.relay !== relay) return;
      var fromPeer = String(env.from).split('/')[0];
      if (fromPeer === relay.peerId) return; // eco da própria mensagem
      if (!relay.seqGuard.accept(env.from, env.seq)) return; // duplicada
      var msg = env.message || {};
      if (topic !== relay.topics.sala || msg.proto !== PROTO) {
        var agora = Date.now();
        if (agora - (relay.incompatibleToastAt || 0) > 20000) {
          relay.incompatibleToastAt = agora;
          toast('Alguém está numa versão antiga do jogo. Peça para ' +
            'recarregar a página — todos precisam estar na mesma ' +
            'versão.');
        }
        return;
      }
      if (env.to !== 'todos' && env.to !== relay.peerId) return;
      if (ui.peer) ui.peer.receive(fromPeer, msg);
    }).catch(function () { /* mensagem inválida: descarta */ });
  }
  function stopRelay() {
    if (!ui.relay) return;
    clearInterval(ui.relay.pingTimer);
    clearInterval(ui.relay.checkTimer);
    clearInterval(ui.relay.joinTimer);
    clearInterval(ui.relay.codeTimer);
    clearInterval(ui.relay.codeFastTimer);
    if (ui.relay.mqtt) ui.relay.mqtt.close();
    ui.relay = null;
    ui.relayStatus = null;
    atualizarBolinhaStatus();
  }
  function newRelay(secret, brokerIndex, onlyBroker) {
    return {
      secret: secret, brokerIndex: brokerIndex, onlyBroker: onlyBroker,
      topics: null, key: null, mqtt: null, seq: 0,
      session: randomHex(6), sendQueue: Promise.resolve(),
      recvQueue: Promise.resolve(), seqGuard: makeSeqGuard(),
      peerId: null, roomCode: null, roomCodeTs: 0, codeTopic: null,
      codePronto: true,
      pingTimer: null, checkTimer: null, joinTimer: null,
      codeTimer: null, codeFastTimer: null, codeFastUntil: 0,
      joining: null, presenceSig: '', incompatibleToastAt: 0
    };
  }
  function prepareRelay(relay) {
    return Promise.resolve().then(function () {
      return Promise.all([deriveTopics(relay.secret),
        importRoomKey(relay.secret)]);
    }).then(function (parts) {
      relay.topics = parts[0];
      relay.key = parts[1];
      return relay.roomCode ? roomCodeTopic(relay.roomCode)
        : Promise.resolve(null);
    }).then(function (topic) {
      relay.codeTopic = topic;
      /* id estável deste aparelho nesta sala (mesmo lugar ao voltar) */
      var storageKey = 'pipoca-aparelho-' + relay.topics.room;
      relay.peerId = null;
      try { relay.peerId = localStorage.getItem(storageKey); }
      catch (e) { /* ok */ }
      if (!relay.peerId) {
        relay.peerId = 'j' + randomHex(8);
        try { localStorage.setItem(storageKey, relay.peerId); }
        catch (e) { /* ok */ }
      }
    });
  }
  /* Qualquer par que já entrou guarda o convite (cifrado com o código)
     retido no servidor, para quem digitar o código curto encontrar a
     sala. Republicado a cada conexão e a cada minuto por quem estiver
     presente — o código não morre com a sala viva. */
  function publishRoomCode(relay) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected ||
        !relay.roomCode || !relay.codeTopic || !relay.codePronto) return;
    if (!ui.peer || !ui.peer.joined) return;
    var brokerIndex = relay.brokerIndex;
    var code = relay.roomCode, topic = relay.codeTopic;
    var nomes = ui.peer.state ? ui.peer.state.players.map(function (p) {
      return p.name;
    }) : [];
    encryptInviteForCode(code, encodeInvite(relay.secret, brokerIndex),
      { ts: Date.now(), nomes: nomes,
        fase: ui.peer.state ? ui.peer.state.phase : null })
      .then(function (payload) {
        if (ui.relay === relay && relay.mqtt && relay.mqtt.connected &&
            relay.brokerIndex === brokerIndex &&
            relay.roomCode === code && relay.codeTopic === topic) {
          relay.mqtt.publish(topic, payload, { qos: 1, retain: true });
        }
      }).catch(function () { /* daqui a um minuto republica */ });
  }
  /* Republicação frequente do código nos primeiros instantes (criar/
     entrar/reconectar/abrir o convite): a cada 4s por 1 minuto,
     depois volta ao ritmo calmo de 50s. */
  function republicarCodigoComFrequencia(relay, duracaoMs) {
    if (!relay) return;
    relay.codeFastUntil = Math.max(relay.codeFastUntil || 0,
      Date.now() + (duracaoMs || 60000));
    publishRoomCode(relay);
    if (relay.codeFastTimer) return;
    relay.codeFastTimer = setInterval(function () {
      if (ui.relay !== relay || Date.now() > relay.codeFastUntil) {
        clearInterval(relay.codeFastTimer);
        relay.codeFastTimer = null;
        return;
      }
      publishRoomCode(relay);
    }, 4000);
  }
  function publishCodeRevoked(relay, oldCode, oldTopic, ts) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected || !oldTopic) {
      return;
    }
    encryptInviteForCode(oldCode, null, { ts: ts, revogado: true })
      .then(function (payload) {
        if (relay.mqtt && relay.mqtt.connected) {
          relay.mqtt.publish(oldTopic, payload,
            { qos: 1, retain: true });
        }
      }).catch(function () { /* o código novo já está valendo */ });
  }
  /* Adota um código para esta sala (sorteado, trocado pela ↻ ou
     aprendido de outro par). Vale o mais recente; ninguém cai. */
  function aplicarCodigoSala(code, ts, origem) {
    var relay = ui.relay;
    code = normalizeRoomCode(code);
    if (!relay || !code) return false;
    ts = ts || 0;
    if (relay.roomCode === code) {
      if (ts > relay.roomCodeTs) relay.roomCodeTs = ts;
      return false;
    }
    if (relay.roomCode && ts < relay.roomCodeTs) return false;
    if (relay.roomCode && ts === relay.roomCodeTs &&
        code > relay.roomCode) return false;
    var oldCode = relay.roomCode, oldTopic = relay.codeTopic;
    relay.roomCode = code;
    relay.roomCodeTs = ts;
    relay.codePronto = true;
    roomCodeTopic(code).then(function (topic) {
      if (ui.relay !== relay || relay.roomCode !== code) return;
      relay.codeTopic = topic;
      if (origem === 'local' && oldCode && oldTopic) {
        publishCodeRevoked(relay, oldCode, oldTopic, ts);
      }
      publishRoomCode(relay);
      persistGame();
      if (ui.view) render();
      if (ui.conviteAberto) refreshInvite();
    });
    persistGame();
    if (ui.view) render();
    return true;
  }
  function clearRoomCode(relay) {
    if (!relay || !relay.mqtt || !relay.mqtt.connected ||
        !relay.codeTopic) return;
    try {
      relay.mqtt.publish(relay.codeTopic, '', { qos: 1, retain: true });
    } catch (e) { /* sala acabando de qualquer jeito */ }
  }
  function setupPeer(relay, name) {
    ui.peer = makePeer({
      peerId: relay.peerId,
      myId: relay.peerId,
      name: name,
      send: function (to, msg) { relaySend(to, msg); },
      onChange: onPeerChange,
      onPresence: function () {
        var sig = JSON.stringify(presenceMap());
        if (sig !== relay.presenceSig) {
          relay.presenceSig = sig;
          refreshView();
          if (ui.view) render();
        }
      },
      onIncompatible: function () { /* tratado em relayReceive */ },
      getRoomCode: function () {
        return ui.relay && ui.relay.roomCode
          ? { code: ui.relay.roomCode, ts: ui.relay.roomCodeTs } : null;
      },
      onRoomCode: function (code, ts) {
        aplicarCodigoSala(code, ts, 'par');
      }
    });
    return ui.peer;
  }
  function connectRelay(relay) {
    relay.mqtt = connectMqtt(relay.brokerIndex, relay.onlyBroker, {
      onConnect: function (controller) {
        relay.brokerIndex = controller.brokerIndex;
        controller.client.subscribe(relay.topics.sala, { qos: 1 });
        publishRoomCode(relay);
        republicarCodigoComFrequencia(relay);
        if (ui.peer) {
          ui.peer.announcePresence();
          ui.peer.requestSync(true); // pega ações que perdeu fora
        }
        persistGame();
        if (ui.view) render();
      },
      onMessage: function (topic, text) { relayReceive(topic, text); }
    });
    clearInterval(relay.pingTimer);
    clearInterval(relay.checkTimer);
    clearInterval(relay.codeTimer);
    relay.codeTimer = setInterval(function () {
      publishRoomCode(relay);
    }, 50000);
    /* presença: heartbeat a cada 5s; quem some por 15s aparece
       desconectado (sem sair da partida) */
    relay.pingTimer = setInterval(function () {
      if (ui.peer && ui.peer.joined) {
        ui.peer.announcePresence();
        ui.peer.checkSync(); // ficou para trás? pede snapshot de novo
      }
    }, 5000);
    relay.checkTimer = setInterval(function () {
      var sig = JSON.stringify(presenceMap());
      if (sig !== relay.presenceSig) {
        relay.presenceSig = sig;
        refreshView();
        if (ui.view) render();
      }
    }, 5000);
  }
  function startRelay(secret, brokerIndex, onlyBroker, name, roomCode,
      roomCodeTs) {
    stopRelay();
    var relay = newRelay(secret, brokerIndex, onlyBroker);
    relay.roomCode = normalizeRoomCode(roomCode);
    relay.roomCodeTs = roomCodeTs || 0;
    ui.relay = relay;
    setRelayStatus('conectando');
    return prepareRelay(relay).then(function () {
      if (ui.relay !== relay) throw new Error('cancelado');
      setupPeer(relay, name);
      return relay;
    });
  }

  /* ---------- criar sala / entrar / continuar ---------- */
  function criarSala() {
    var name = saveName();
    if (!name) { avisarFaltaNome(); return; }
    ui.pendingInvite = null;
    limparHashConvite();
    var secret = randomBytes(16);
    startRelay(secret, 0, false, name, randomRoomCode(), Date.now())
      .then(function (relay) {
        if (ui.relay !== relay) return;
        relay.codePronto = false; // confere se o código está livre
        ui.role = 'peer';
        ui.myId = relay.peerId;
        ui.ultimoEventoSeq = -1;
        var seedBytes = randomBytes(16), seed = [];
        for (var si = 0; si < 4; si++) {
          seed.push((seedBytes[si * 4] * 16777216 +
            seedBytes[si * 4 + 1] * 65536 + seedBytes[si * 4 + 2] * 256 +
            seedBytes[si * 4 + 3]) >>> 0);
        }
        ui.peer.setGenesis(createGame(name, seed, relay.peerId,
          corParaEntrar(), ui.escaladaCriar));
        connectRelay(relay);
        conferirCodigoLivre(relay, 0);
        persistGame();
        requestWakeLock();
        render();
      }).catch(function () { setRelayStatus('falhou'); });
  }
  function continuarSalva() {
    ui.pendingInvite = null;
    limparHashConvite();
    var saved = savedGame();
    if (!saved) { toast('Nenhuma partida salva.'); return; }
    var name = saveName() || saved.name || 'Jogador';
    var secret = b64urlToBytes(saved.secret);
    startRelay(secret, saved.brokerIndex || 0, true, name,
        saved.roomCode, saved.roomCodeTs || 0)
      .then(function (relay) {
        if (ui.relay !== relay) return;
        ui.role = 'peer';
        ui.myId = saved.myId;
        ui.peer.myId = saved.myId;
        ui.ultimoEventoSeq = -1;
        ui.peer.setGenesis(saved.state);
        connectRelay(relay);
        persistGame();
        requestWakeLock();
        render();
        toast('Partida restaurada. Sincronizando com quem estiver ' +
          'na sala…');
      }).catch(function () { setRelayStatus('falhou'); });
  }
  function entrarNaSala(invite, codigoDigitado) {
    if (ui.relay && ui.relay.joining && ui.relay.secret && invite.secret &&
        bytesToB64url(ui.relay.secret) ===
          bytesToB64url(invite.secret)) return;
    var name = saveName();
    if (!name) { avisarFaltaNome(); return; }
    /* entrada explícita manda: mesmo com partida salva de outra sala,
       entra nesta; a salva só é substituída depois de entrar de fato */
    ui.pendingInvite = null;
    limparHashConvite();
    var destino = entryDestination(savedGame(), invite);
    startRelay(invite.secret, invite.brokerIndex, true, name,
        codigoDigitado || null, codigoDigitado ? Date.now() : 0)
      .then(function (relay) {
        if (ui.relay !== relay) return;
        relay.joining = { name: name, color: corParaEntrar(),
          since: Date.now(), probing: false, destino: destino,
          inviteText: encodeInvite(invite.secret, invite.brokerIndex) };
        ui.ultimoEventoSeq = -1;
        openModal('<h2>Entrando na sala…</h2>' +
          '<p class="legenda">Pedindo a partida a quem já está na ' +
          'sala. Mantenha esta página aberta.</p>' +
          '<button class="botao fantasma" ' +
          'data-action="cancelar-entrada-servidor">Cancelar</button>');
        connectRelay(relay);
        relay.joinTimer = setInterval(function () {
          if (ui.relay !== relay || !relay.joining) {
            clearInterval(relay.joinTimer);
            return;
          }
          if (ui.peer && !relay.joining.probing) {
            ui.peer.requestSync(true);
          }
          if (Date.now() - relay.joining.since > 20000) {
            clearInterval(relay.joinTimer);
            relay.joining = null;
            stopRelay();
            ui.peer = null; ui.role = null; ui.view = null;
            ui.myId = null;
            openModal('<h2>Ninguém respondeu</h2>' +
              '<p class="legenda">Não achei ninguém nesta sala. ' +
              'Confira o código e se quem está jogando está com a ' +
              'página aberta.' +
              (savedGame()
                ? ' Sua partida salva continua guardada neste ' +
                  'dispositivo.'
                : '') + '</p>' +
              '<button class="botao" data-action="voltar-inicio">' +
              'Voltar ao início</button>');
          }
        }, 2500);
      }).catch(function () {
        openModal('<h2>Não deu para entrar</h2><p class="legenda">Não ' +
          'consegui preparar a conexão neste navegador.</p>' +
          '<button class="botao" data-action="voltar-inicio">' +
          'Voltar ao início</button>');
      });
  }
  function concluirEntrada() {
    ui.pendingInvite = null;
    limparHashConvite();
    var relay = ui.relay;
    if (relay) {
      relay.joining = null;
      clearInterval(relay.joinTimer);
    }
    ui.role = 'peer';
    ui.peer.joined = true;
    ui.peer.announcePresence();
    republicarCodigoComFrequencia(relay);
    closeModal();
    requestWakeLock();
    toast('Você entrou na sala!');
    refreshView();
    persistGame();
    render();
  }
  function falharEntrada(message) {
    stopRelay();
    ui.peer = null; ui.role = null; ui.view = null; ui.myId = null;
    ui.state = null;
    openModal('<h2>Não deu para entrar</h2><p class="legenda">' +
      esc(message) + '</p>' +
      '<button class="botao" data-action="voltar-inicio">' +
      'Voltar ao início</button>');
  }
  /* Com o snapshot na mão, decide: retomar o lugar, assumir o nome que
     estava desconectado, entrar como jogador novo ou recusar. */
  function decidirEntrada() {
    var relay = ui.relay;
    if (!relay || !relay.joining || relay.joining.probing) return;
    if (!relay.joining.settled) {
      if (!relay.joining.settleTimer) {
        relay.joining.settleTimer = setTimeout(function () {
          if (ui.relay !== relay || !relay.joining) return;
          relay.joining.settled = true;
          decidirEntrada();
        }, 600);
      }
      return;
    }
    var joining = relay.joining;
    if (joining.inviteText &&
        bytesToB64url(decodeInvite(joining.inviteText).secret) !==
          bytesToB64url(relay.secret)) {
      falharEntrada('Esse convite não é da sala que você pediu. ' +
        'Confira o código e tente de novo.');
      return;
    }
    var plan = planJoin(ui.peer.state, relay.peerId, joining.name);
    if (plan.kind === 'error') { falharEntrada(plan.message); return; }
    if (plan.kind === 'resume') {
      ui.myId = plan.playerId;
      ui.peer.myId = plan.playerId;
      concluirEntrada();
      return;
    }
    if (plan.kind === 'claim') {
      joining.probing = true;
      ui.peer.askPresence();
      setTimeout(function () {
        if (ui.relay !== relay || !relay.joining) return;
        var p = ui.peer.presence[plan.playerId];
        if (p && !p.offline && Date.now() - p.last < 10000 &&
            p.peer !== relay.peerId) {
          falharEntrada('Já há um jogador chamado ' + joining.name +
            ' conectado na sala. Escolha outro nome e entre de novo.');
          return;
        }
        ui.myId = plan.playerId;
        ui.peer.myId = plan.playerId;
        concluirEntrada();
      }, 1300);
      return;
    }
    ui.myId = relay.peerId;
    ui.peer.myId = relay.peerId;
    var result = ui.peer.doAction({ type: 'addPlayer',
      player: { id: relay.peerId, name: joining.name,
        color: joining.color || null } });
    if (!result.ok) { falharEntrada(result.error); return; }
    concluirEntrada();
  }
  function inviteQrText() {
    if (!ui.relay || !ui.relay.secret) return '';
    return inviteUrl(location.href, ui.relay.secret,
      ui.relay.brokerIndex);
  }
  function joinedPlayersHtml() {
    if (!ui.view || !ui.view.players) return '';
    var chips = ui.view.players.map(function (p) {
      return '<span class="chip-entrou' + (p.connected ? '' : ' fora') +
        '">' + colorDotHtml(p, ui.view) + nomeDeHtml(p) +
        (p.star ? ' <span class="estrela">★</span>' : '') +
        (p.id === ui.view.youId ? ' (você)' : '') +
        (p.connected ? '' : ' · desconectado') + '</span>';
    }).join('');
    return '<div class="quem-entrou"><p class="quem-entrou-titulo">' +
      'Quem já entrou: ' + ui.view.players.length + '</p>' +
      '<div class="chips-entrou">' + chips + '</div></div>';
  }
  /* Bloco do convite: código grande com ↻, quem já entrou, selo da
     Escalada e o QR Code (só quando toca em Mostrar QR Code). */
  function inviteBlockHtml() {
    var code = ui.relay && ui.relay.roomCode;
    return (code
        ? '<div class="codigo-sala-destaque"><span>Código da sala</span>' +
          '<div class="codigo-sala-linha"><strong>' + esc(code) +
          '</strong>' +
          '<button type="button" class="atualizar-codigo" ' +
          'data-action="atualizar-codigo" ' +
          'aria-label="Atualizar o código da sala" ' +
          'title="Atualizar o código da sala">↻</button></div></div>'
        : '') +
      joinedPlayersHtml() +
      (ui.view && ui.view.escalada
        ? '<p class="escalada-selo">Escalada ligada</p>' : '') +
      '<div class="convite-acoes">' +
      '<button class="botao secundario mostrar-qr" ' +
      'data-action="alternar-qr" aria-expanded="' +
      (ui.qrAberto ? 'true' : 'false') + '">' +
      (ui.qrAberto ? 'Esconder QR Code' : 'Mostrar QR Code') +
      '</button></div>' +
      (ui.qrAberto ? '<canvas id="qr-canvas" class="qr"></canvas>' : '');
  }
  function refreshInvite() {
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    } else {
      render();
    }
    if (ui.qrAberto) showQr(inviteQrText());
  }
  function openInviteModal(manter) {
    if (!manter) ui.qrAberto = false;
    ui.conviteAberto = true;
    if (!manter) republicarCodigoComFrequencia(ui.relay, 30000);
    openModal('<h2>Convite para a sala</h2>' +
      (ui.relayStatus === 'conectado' ? ''
        : '<p class="legenda">Conectando… quem digitar o código entra ' +
          'assim que conectar.</p>') +
      inviteBlockHtml() +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Fechar</button>');
    if (ui.qrAberto) showQr(inviteQrText());
  }
  function acceptInvite(text, codigoDigitado) {
    var invite;
    try { invite = decodeInvite(text); }
    catch (e) { toast(e.message); return; }
    limparHashConvite();
    if (!saveName()) {
      /* sem nome ainda: tela do nome, com o convite guardado */
      ui.pendingInvite = encodeInvite(invite.secret, invite.brokerIndex);
      closeModal();
      render();
      return;
    }
    ui.pendingInvite = null;
    entrarNaSala(invite, codigoDigitado);
  }

  /* Procura salas pelo código curto nos servidores conhecidos, em
     paralelo, e junta os candidatos (colisão de 3 letras pode ter
     duas salas; quem entra escolhe pelos nomes). */
  var codeLookup = null;
  function cancelCodeLookup() {
    if (!codeLookup) return;
    codeLookup.cancelled = true;
    codeLookup.clients.forEach(function (c) {
      try { c.end(true); } catch (e) { /* ok */ }
    });
    codeLookup = null;
  }
  function findCodeCandidates(code, maxMs) {
    return roomCodeTopic(code).then(function (topic) {
      return new Promise(function (resolve) {
        if (!global.mqtt) return resolve({ revogado: false, salas: [] });
        var lookup = { cancelled: false, clients: [] };
        codeLookup = lookup;
        var candidatos = [], done = false, graceTimer = null;
        function finish() {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearTimeout(graceTimer);
          lookup.clients.forEach(function (c) {
            try { c.end(true); } catch (e) { /* ok */ }
          });
          if (codeLookup === lookup) codeLookup = null;
          resolve(lookup.cancelled ? 'cancelado'
            : chooseCodeCandidates(candidatos));
        }
        var timer = setTimeout(finish, maxMs || 15000);
        BROKERS.forEach(function (url) {
          var client;
          try {
            client = global.mqtt.connect(url, {
              clientId: 'pipoca-codigo-' + randomHex(8),
              clean: true, keepalive: 30, connectTimeout: 8000,
              reconnectPeriod: 0, protocolVersion: 4
            });
          } catch (e) { return; }
          lookup.clients.push(client);
          client.on('connect', function () {
            client.subscribe(topic, { qos: 1 });
          });
          client.on('message', function (t, payload) {
            if (t !== topic || done) return;
            var text = payload.toString();
            if (!text) return; // retido limpo (sala encerrada)
            decryptInviteWithCode(code, text).then(function (found) {
              if (!found || done) return;
              candidatos.push(found);
              if (!graceTimer) graceTimer = setTimeout(finish, 2500);
            });
          });
          client.on('error', function () { /* outro servidor responde */ });
        });
        if (!lookup.clients.length) finish();
      });
    });
  }
  /* Antes de adotar um código sorteado/trocado, confere se já há outra
     sala viva com ele; se houver, sorteia outro. Servidor inacessível
     não trava: adota e publica mesmo assim. */
  function conferirCodigoLivre(relay, tentativas) {
    var code = relay.roomCode;
    if (!code) { relay.codePronto = true; return; }
    findCodeCandidates(code, 3000).then(function (resultado) {
      if (ui.relay !== relay || relay.roomCode !== code) return;
      var meuSegredo = bytesToB64url(relay.secret);
      var ocupada = resultado && resultado.salas && resultado.salas.some(
        function (sala) {
          var segredo = null;
          try {
            segredo = bytesToB64url(decodeInvite(sala.invite).secret);
          } catch (e) { /* convite inválido não ocupa */ }
          return segredo && segredo !== meuSegredo &&
            Date.now() - (sala.ts || 0) < 10 * 60 * 1000;
        });
      if (ocupada && tentativas < 6) {
        aplicarCodigoSala(randomRoomCode(), Date.now(), 'local');
        relay.codePronto = false;
        conferirCodigoLivre(relay, tentativas + 1);
        return;
      }
      relay.codePronto = true;
      republicarCodigoComFrequencia(relay);
      if (ui.view) render();
    }).catch(function () {
      if (ui.relay === relay) {
        relay.codePronto = true;
        republicarCodigoComFrequencia(relay);
      }
    });
  }
  function gerarNovoCodigo() {
    var relay = ui.relay;
    if (!relay || !ui.peer || !ui.peer.joined) return;
    var novo = randomRoomCode();
    while (novo === relay.roomCode) novo = randomRoomCode();
    var ts = Date.now();
    aplicarCodigoSala(novo, ts, 'local');
    relay.codePronto = false;
    ui.peer.announceRoomCode(novo, ts);
    conferirCodigoLivre(relay, 0);
    toast('Código novo da sala: ' + novo);
    refreshInvite();
  }
  function enterByCode(rawCode) {
    if (!nomePreenchido()) {
      if ($modal.classList.contains('aberto')) {
        toast('Preencha seu nome para entrar');
      } else {
        avisarFaltaNome();
      }
      return;
    }
    var code = normalizeRoomCode(rawCode);
    if (!code) {
      toast('O código tem 3 letras. Confira e tente de novo.');
      return;
    }
    saveName();
    /* código recém-criado pode levar segundos para aparecer no
       servidor: repete a busca por até ~18s, cancelável */
    var busca = { cancelada: false };
    ui.buscaCodigo = busca;
    var limite = Date.now() + 18000;
    var tentativa = 0;
    function mostrarProcurando() {
      openModal('<h2>Procurando a sala…</h2>' +
        '<p class="legenda">Código <strong>' + esc(code) + '</strong>. ' +
        (tentativa === 0
          ? 'Um instante.'
          : 'Ainda procurando — se o código acabou de ser criado, ' +
            'ele pode levar alguns segundos para funcionar.') + '</p>' +
        '<button class="botao fantasma" ' +
        'data-action="cancelar-busca-codigo">Cancelar</button>');
    }
    function tentar() {
      if (busca.cancelada) return;
      mostrarProcurando();
      tentativa++;
      findCodeCandidates(code, 6000).then(function (resultado) {
        if (busca.cancelada || resultado === 'cancelado') return;
        if (!resultado.revogado && !resultado.salas.length &&
            Date.now() < limite) {
          setTimeout(tentar, 800);
          return;
        }
        resolverBuscaCodigo(code, resultado);
      }).catch(function () {
        if (busca.cancelada) return;
        if (Date.now() < limite) { setTimeout(tentar, 800); return; }
        toast('Não achei sala com esse código. Confira as letras e ' +
          'tente de novo.');
        closeModal();
      });
    }
    tentar();
  }
  function resolverBuscaCodigo(code, resultado) {
    if (resultado.revogado) {
      openModal('<h2>Esse código foi trocado</h2>' +
        '<p class="legenda">Quem está na sala gerou um código novo e ' +
        'o <strong>' + esc(code) + '</strong> não vale mais. Peça o ' +
        'código novo a quem está jogando.</p>' +
        '<button class="botao" data-action="entrar-sala">' +
        'Tentar de novo</button>' +
        '<button class="botao fantasma" data-action="cancelar-entrada">' +
        'Cancelar</button>');
      return;
    }
    if (!resultado.salas.length) {
      openModal('<h2>Não achei a sala</h2>' +
        '<p class="legenda">Não achei sala com esse código. Confira ' +
        'as letras e tente de novo — ou peça a quem está na sala ' +
        'para tocar na setinha ↻ ao lado do código e mandar o ' +
        'código novo.' +
        (savedGame()
          ? ' Sua partida salva continua guardada neste dispositivo.'
          : '') + '</p>' +
        '<button class="botao" data-action="entrar-sala">' +
        'Tentar de novo</button>' +
        '<button class="botao fantasma" data-action="cancelar-entrada">' +
        'Cancelar</button>');
      return;
    }
    if (resultado.salas.length > 1) {
      ui.codigoCandidatos = { code: code, salas: resultado.salas };
      var opcoes = resultado.salas.map(function (sala, i) {
        var nomes = sala.nomes && sala.nomes.length
          ? sala.nomes.join(', ') : 'jogadores sem nome no convite';
        return '<button class="botao grande" ' +
          'data-action="escolher-sala-codigo" data-id="' + i + '">' +
          'Sala de ' + esc(nomes) +
          (sala.fase && sala.fase !== 'lobby' ? ' (jogando)' : '') +
          '</button>';
      }).join('');
      openModal('<h2>Tem mais de uma sala com esse código</h2>' +
        '<p class="legenda">Confira quem já está na sua sala e toque ' +
        'nela:</p>' + opcoes +
        '<button class="botao fantasma" data-action="cancelar-entrada">' +
        'Cancelar</button>');
      return;
    }
    acceptInvite(resultado.salas[0].invite, code);
  }

  /* ---------- Como jogar (sucinto, atualizado com o jogo) ---------- */
  function regrasHtml() {
    var escalada = ui.view ? ui.view.escalada : ui.escaladaCriar;
    return '<h2>Como jogar</h2>' +
      '<div class="regras">' +
      '<p><strong>Objetivo:</strong> apresentar uma formação e ficar ' +
      'sem nenhuma Pipoca dentro da Panela. A 1ª vitória põe a ' +
      'estrela ★ na sua Panela; a 2ª vence a partida. Na 2ª, a ' +
      'panela de pressão estoura para todos, as duas estrelas ' +
      'saem uma de cada vez e aparece quem venceu — toque na ' +
      'tela depois do nome para fechar.</p>' +
      '<p><strong>Jogadores:</strong> número par (2, 4, 6... até 20). ' +
      'Cada par joga com um deck; você recebe 8 Pipocas no Nível 1. ' +
      'As de <em>dentro</em> da Panela jogam; as de <em>fora</em>, ' +
      'não. Ninguém vê quantas cartas o outro tem.</p>' +
      '<p><strong>Formações</strong> (da mais fraca à mais forte): ' +
      'carta única &lt; sequência de duas &lt; sequência de três ' +
      '&lt; par &lt; trinca. Na mesma formação, maior valor ganha ' +
      '(sequência pelo maior número; não dá a volta: 16 é o maior).' +
      '</p>' +
      (escalada
        ? '<p><strong>Escalada ligada:</strong> quem abre a ' +
          'disputa começa sempre com <strong>uma carta só</strong>, ' +
          'de qualquer valor — é uma escalada, não se entra direto ' +
          'na potência máxima. A resposta é qualquer formação ' +
          'mais forte na hierarquia, sem trava de quantidade: ' +
          'carta única maior supera carta única, sequência de ' +
          'duas supera carta única, par supera sequência de três ' +
          'mesmo com menos cartas, e assim por diante. Única ' +
          'exceção da abertura: se forem as suas últimas cartas ' +
          'de dentro, pode apresentar a formação inteira pra ' +
          'esvaziar a Panela e vencer a rodada.</p>'
        : '<p><strong>Sem Escalada:</strong> a abertura pode ter ' +
          'qualquer tamanho e pode responder com qualquer formação ' +
          'mais forte, de qualquer tamanho.</p>') +
      '<p><strong>Na sua vez</strong> aparece “Sua vez” maior ' +
      'pulsando em laranja escuro no topo. Toque ' +
      'numa carta do leque ' +
      'para vê-la flutuando à frente e arraste para cima para ' +
      'escolher (até 3) — ou segure e já arraste para cima direto ' +
      'do leque. Para baixo, desiste. Declare os valores: o botão ' +
      'Jogar fica ao lado das cartas escolhidas e só habilita se ' +
      'a formação superar a da mesa (demorando, ele pisca aos 10, ' +
      '20 e 30 segundos) — ou passe pelo botão Passar no ' +
      'topo. Declare um ' +
      'dos dois valores impressos tocando nele; tocando de novo, ' +
      'ele desclica e fica sem nenhum, pra pensar de novo. O ' +
      'curinga vale qualquer número de 1 a 16: toque num ' +
      'curinga escolhido e abre uma janela com todos os ' +
      'curingas escolhidos — troque de um para outro nas ' +
      'miniaturas, declare cada valor na barrinha numerada e ' +
      'dê um OK só e o Jogar acende se a formação superar. ' +
      '“Limpar este” desclica ' +
      'o curinga aberto; fechar a janela sem OK não declara ' +
      'nada.</p>' +
      '<p><strong>Trinca de 16 é insuperável:</strong> nem outra ' +
      'trinca de 16 empata, porque a resposta precisa superar. O ' +
      'jogo mostra a jogada, declara que o dono ganhou a disputa e ' +
      'o próximo só passa — o botão Passar pisca e já abre a ' +
      'escolha da carta <em>de fora</em> que volta para dentro da ' +
      'Panela (sem carta elegível fora, estoura uma de dentro). ' +
      'É a única formação insuperável: par de 16, por exemplo, ' +
      'ainda pode receber uma trinca.</p>' +
      '<p><strong>Formação superada:</strong> o dono recolhe as ' +
      'cartas e cada uma sobe de nível (gira ou vira a face): a ' +
      'animação escreve <em>Evoluiu</em> no topo dela, e só ' +
      'quando ela vira curinga (Nível 4) escreve <em>Estourou</em> ' +
      '— e ela volta pra dentro da sua Panela como curinga, pra ' +
      'usar de novo. Só sai de vez, e nunca volta, a carta que ' +
      'já estava no Nível 4 quando estourou.</p>' +
      '<p><strong>Passar</strong> encerra a disputa: quem passa traz ' +
      'uma carta de fora para dentro, no mesmo nível, sem ' +
      'estourar nem evoluir — ela só volta (curinga nunca ' +
      'volta; sem carta elegível fora, evolui/estoura uma de ' +
      'dentro). O dono da formação põe aquelas cartas fora, sem ' +
      'mudar de ' +
      'nível, e abre-se uma nova disputa.</p>' +
      '<p><strong>Começo:</strong> na 1ª rodada, sorteio. Nas ' +
      'seguintes, quem abre gira para o próximo da ordem. Nova ' +
      'rodada redistribui as cartas no Nível 1, mantendo as ' +
      'estrelas.</p>' +
      '<p>O botão ☀/☾ no topo alterna entre o modo claro ' +
      '(creme) e o escuro; a escolha fica salva no aparelho.</p>' +
      '<p>Arraste uma carta de lado no leque para mudar de posição ' +
      '(o contorno mostra onde ela fica). As cartas de fora ficam ' +
      'atrás da Panela: toque nela para vê-las em leque.</p>' +
      '</div>' +
      '<button class="botao" data-action="fechar-modal">Entendi</button>';
  }
  function abrirRegras() {
    openModal(regrasHtml(), 'modal-regras');
  }

  /* ---------- tela inicial ---------- */
  function nomeCampoHtml() {
    var nome = ui.nomeDigitado != null ? ui.nomeDigitado
      : (localStorage.getItem('pipoca-nome') || '');
    var cor = playerColorInfo(corParaEntrar());
    return '<label class="campo-nome"><span>Seu nome</span>' +
      '<span class="nome-linha">' +
      '<button type="button" class="cor-bolinha tocavel" ' +
      'style="background-color:' + cor.hex + '" ' +
      'data-action="escolher-cor" aria-label="Sua cor: ' +
      esc(cor.name) + '. Toque para trocar" title="Sua cor: ' +
      esc(cor.name) + ' — toque para trocar"></button>' +
      '<input id="nome" class="entrada" maxlength="30" ' +
      'placeholder="Como vão te chamar na sala" value="' + esc(nome) +
      '" autocomplete="name" enterkeyhint="go"></span></label>' +
      '<p id="aviso-nome" class="aviso-nome' +
      (nomePreenchido(nome) ? ' oculta' : '') +
      '">Preencha seu nome para entrar</p>';
  }
  function renderHome() {
    document.body.classList.remove('na-mesa');
    atualizarVez();
    atualizarBolinhaStatus();
    atualizarBotoesCabecalho();
    if (ui.pendingInvite) return renderInviteLanding();
    var salva = savedGame();
    var nomeOk = nomePreenchido(
      ui.nomeDigitado != null ? ui.nomeDigitado
        : (localStorage.getItem('pipoca-nome') || ''));
    var cinza = nomeOk ? '' : ' cinza-sem-nome';
    var entrarAberto = ui.inicioAberto === 'entrar';
    $app.innerHTML =
      '<section class="inicio">' +
      '<h1 class="titulo-jogo">Pipoca</h1>' +
      '<p class="subtitulo">Estoure, supere e esvazie a Panela.</p>' +
      nomeCampoHtml() +
      '<div class="inicio-botoes">' +
      (salva
        ? '<button type="button" class="botao grande continuar' +
          cinza + '" data-action="continuar-salva" data-criar-sala' +
          attrsExigeNome() + '>Continuar partida salva</button>'
        : '') +
      /* Criar uma sala + faixinha da Escalada grudada embaixo:
         texto e chave juntos no meio, acende dourado quando ligada */
      '<div class="criar-bloco">' +
      '<button type="button" class="botao grande criar' + cinza +
      '" data-action="criar-sala" data-criar-sala' + attrsExigeNome() +
      '>Criar uma sala</button>' +
      '<button type="button" class="escalada-opcao' +
      (ui.escaladaCriar ? ' ligada' : '') +
      '" data-action="alternar-escalada" role="switch" ' +
      'aria-checked="' + (ui.escaladaCriar ? 'true' : 'false') +
      '" aria-label="Escalada: quem abre a disputa começa com ' +
      'uma carta só">' +
      '<span class="escalada-texto">Escalada</span>' +
      '<span class="escalada-interruptor" aria-hidden="true">' +
      '<span class="escalada-bolinha"></span></span></button>' +
      '</div>' +
      '<button type="button" class="botao grande entrar' + cinza +
      '" data-action="entrar-sala" data-entrar-sala' + attrsExigeNome() +
      ' aria-expanded="' + (entrarAberto ? 'true' : 'false') + '">' +
      'Entrar numa sala</button>' +
      (entrarAberto
        ? '<div class="entrar-expande">' +
          '<div class="codigo-entrada">' +
          '<input class="entrada codigo-sala-input" maxlength="3" ' +
          'placeholder="Código de 3 letras" ' +
          'aria-label="Código da sala" value="' +
          esc(ui.codigoDigitado || '') +
          '" autocomplete="off" autocapitalize="characters" ' +
          'spellcheck="false" enterkeyhint="go">' +
          '<button type="button" class="botao codigo-entrar" ' +
          'data-action="entrar-com-codigo"' +
          (nomeOk && codigoCompleto(ui.codigoDigitado)
            ? '' : ' disabled') + '>Entrar</button></div>' +
          '<button type="button" class="botao secundario ler-qr' +
          cinza + '" data-action="ler-qr" data-ler-qr' +
          attrsExigeNome() + '>Ler QR Code</button>' +
          '</div>'
        : '') +
      '</div>' +
      '<button type="button" class="como-jogar-link" ' +
      'data-action="regras">Como jogar</button>' +
      '<p class="versao">versão ' + VERSAO_ATUAL + '</p>' +
      '</section>';
    ligarCamposInicio();
  }
  /* Quem escaneou o QR Code e ainda não tem nome: só o nome e o
     botão de entrar naquela sala. */
  function renderInviteLanding() {
    var nomeOk = nomePreenchido(
      ui.nomeDigitado != null ? ui.nomeDigitado
        : (localStorage.getItem('pipoca-nome') || ''));
    $app.innerHTML =
      '<section class="inicio">' +
      '<h1 class="titulo-jogo">Pipoca</h1>' +
      '<p class="subtitulo">Você foi convidado para uma sala.</p>' +
      nomeCampoHtml() +
      '<div class="inicio-botoes">' +
      '<button type="button" class="botao grande entrar' +
      (nomeOk ? '' : ' cinza-sem-nome') +
      '" data-action="entrar-convite" data-entrar-sala' +
      attrsExigeNome() + '>Entrar na sala</button>' +
      '</div>' +
      '<button type="button" class="como-jogar-link" ' +
      'data-action="cancelar-convite">Agora não</button>' +
      '<p class="versao">versão ' + VERSAO_ATUAL + '</p>' +
      '</section>';
    ligarCamposInicio();
  }
  function ligarCamposInicio() {
    var nome = document.getElementById('nome');
    if (nome) {
      nome.addEventListener('input', function () {
        ui.nomeDigitado = nome.value;
        atualizarBotoesNome();
        /* bolinha acompanha o padrão do nome, se não escolheu cor */
        if (!ui.corInicialManual) {
          var bolinha = document.querySelector(
            '.nome-linha .cor-bolinha');
          if (bolinha) {
            bolinha.style.backgroundColor =
              playerColorInfo(corParaEntrar()).hex;
          }
        }
      });
      nome.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && ui.pendingInvite && nomePreenchido()) {
          acceptInvite(ui.pendingInvite);
        }
      });
    }
    var codigo = document.querySelector('.codigo-sala-input');
    if (codigo) {
      codigo.addEventListener('input', function () {
        codigo.value = codigo.value.toUpperCase()
          .replace(/[^A-Z]/g, '').slice(0, 3);
        ui.codigoDigitado = codigo.value;
        atualizarBotaoEntrarCodigo();
      });
      codigo.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && codigoCompleto(ui.codigoDigitado)) {
          enterByCode(ui.codigoDigitado);
        }
      });
    }
  }

  /* ---------- sala de espera (lobby) ---------- */
  function renderLobby() {
    document.body.classList.remove('na-mesa');
    atualizarVez();
    var view = ui.view;
    var n = view.players.length;
    var impar = n % 2 !== 0;
    $app.innerHTML =
      '<section class="sala">' +
      '<h1 class="titulo-sala">Sala de espera</h1>' +
      inviteBlockHtml() +
      (impar
        ? '<p class="aviso-impar">precisa ser número par pra ' +
          'começar</p>'
        : '') +
      '<button type="button" class="botao grande comecar" ' +
      'data-action="comecar"' + (view.canStart ? '' : ' disabled') +
      '>Começar</button>' +
      '<div class="sala-acoes">' +
      '<button type="button" class="botao secundario" ' +
      'data-action="regras">Como jogar</button>' +
      '<button type="button" class="botao fantasma" ' +
      'data-action="sair">Sair</button>' +
      '</div>' +
      '<p class="versao">versão ' + VERSAO_ATUAL + '</p>' +
      '</section>';
    if (ui.qrAberto) showQr(inviteQrText());
  }

  /* ---------- mesa (prévia aprovada) ----------
   * Topo como no Sea Salt: título + Convite (Placar só quando
   * alguém tem estrela); abaixo só "Rodada N", a vez e a faixa da
   * última ação. Formação ativa no centro, área da frente com as
   * cartas escolhidas, mão dentro da Panela em leque contido,
   * carta da Panela no meio com as de fora em leque fechado atrás
   * dela. Sem selo de nível; carta inteira, sem escurecer. */
  function formacaoTexto(f) {
    if (!f) return '';
    var v = f.valores || [f.valor];
    if (f.cat === 1) return 'Carta ' + f.valor;
    if (f.cat === 2) return 'Sequência ' + v[0] + '–' + v[1];
    if (f.cat === 3) {
      return 'Sequência ' + v[0] + '–' + v[1] + '–' + v[2];
    }
    if (f.cat === 4) return 'Par de ' + f.valor;
    return 'Trinca de ' + f.valor;
  }
  function formacaoAtiva(view) {
    if (!view.active) return null;
    return { cat: view.active.cat, nome: view.active.nome,
      valor: view.active.valor, qtd: view.active.qtd,
      valores: view.active.cards.map(function (c) {
        return c.declared;
      }).sort(function (a, b) { return a - b; }) };
  }
  /* Formação insuperável na mesa (trinca de 16): a jogada fica
     em apresentação por 3 segundos para todos verem, com a
     declaração de que o dono ganhou a disputa; depois, quem
     perdeu faz a ação de passar — o botão Passar pisca e a
     escolha da carta de fora que volta para dentro da Panela
     já abre sozinha (sem elegível fora, abre estourar uma de
     dentro / confirmar). Jogar por cima não é liberado:
     seleção e Jogar ficam bloqueados. */
  function ativaInsuperavel(view) {
    return !!(view && view.phase === 'playing' && view.active &&
      view.active.insuperavel);
  }
  function chaveInsuperavel(view) {
    if (!ativaInsuperavel(view)) return '';
    return view.round + '|' + view.active.playerId + '|' +
      view.currentId + '|' + view.active.cards.map(function (c) {
        return c.uid;
      }).join(',');
  }
  function apresentandoInsuperavel(view) {
    return ativaInsuperavel(view) &&
      ui.insuperavelChave === chaveInsuperavel(view) &&
      Date.now() < ui.insuperavelAte;
  }
  function prepararInsuperavel(view) {
    if (!ativaInsuperavel(view)) {
      ui.insuperavelChave = '';
      ui.insuperavelAte = 0;
      ui.insuperavelAbriu = '';
      return;
    }
    var chave = chaveInsuperavel(view);
    if (ui.insuperavelChave === chave) return;
    ui.insuperavelChave = chave;
    ui.insuperavelAte = Date.now() + 3000;
    /* todos veem a jogada: fecha leque de fora/carta flutuante
       que estivessem cobrindo a mesa */
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.evidenciaUid = null;
    if (minhaVez(view)) ui.selecionadas = [];
    setTimeout(terminarApresentacaoInsuperavel, 3050);
  }
  function terminarApresentacaoInsuperavel() {
    var view = ui.view;
    if (!ativaInsuperavel(view)) return;
    if (Date.now() < ui.insuperavelAte) {
      setTimeout(terminarApresentacaoInsuperavel,
        ui.insuperavelAte - Date.now() + 50);
      return;
    }
    render();
    view = ui.view;
    if (!ativaInsuperavel(view) || !minhaVez(view)) return;
    var chave = chaveInsuperavel(view);
    if (ui.insuperavelAbriu === chave) return;
    if (ui.animando || ui.evidenciaUid ||
        (typeof arrasto !== 'undefined' &&
          (arrasto || arrastoEv || arrastoEsc)) ||
        $modal.classList.contains('aberto')) {
      setTimeout(terminarApresentacaoInsuperavel, 500);
      return;
    }
    /* já abre a ação de quem perdeu: escolher a carta de fora
       que volta para dentro da Panela (ou estourar/confirmar) */
    ui.insuperavelAbriu = chave;
    abrirPassar();
  }
  function linhaVezHtml(view) {
    var vez;
    if (view.phase === 'playing' && view.currentId === view.youId) {
      /* delay negativo: o redesenho retoma o pulso do ponto em
         que estava, sem reiniciar a animação */
      var atraso = ui.vezDesde
        ? -(((Date.now() - ui.vezDesde) % 1800) / 1000) : 0;
      vez = '<span class="sua-vez" style="animation-delay:' +
        atraso.toFixed(3) + 's">Sua vez</span>';
    } else if (view.phase === 'playing') {
      vez = 'Vez de ' + nomeIdHtml(view, view.currentId);
    } else {
      vez = '';
    }
    /* Passar fica no topo, entre a rodada e a vez; fora da vez,
       um espaço do mesmo tamanho mantém a linha sem pular */
    var passar = minhaVez(view)
      ? '<button type="button" class="botao passar topo' +
        (ativaInsuperavel(view) ? ' piscando' : '') + '" ' +
        'data-action="passar"' +
        (apresentandoInsuperavel(view) ? ' disabled' : '') +
        '>Passar</button>'
      : '<span class="botao passar topo passar-espaco" ' +
        'aria-hidden="true">Passar</span>';
    return '<div class="linha-vez">' +
      '<span class="rodada-info">Rodada ' + view.round + '</span>' +
      passar +
      '<span class="vez-info">' + vez + '</span></div>' +
      '<div class="ultima-acao">' + ui.ultimaAcaoHtml + '</div>';
  }
  function formacaoAtivaHtml(view) {
    if (!view.active) {
      var abre = view.currentId === view.youId
        ? 'Nova disputa — você abre a formação'
        : 'Nova disputa — ' + nomeIdHtml(view, view.currentId) +
          ' abre a formação';
      return '<section class="centro"><div class="centro-cartas">' +
        '<div class="centro-vazio">' + abre + '</div></div></section>';
    }
    var a = view.active;
    var dono = a.playerId === view.youId
      ? nomeCorHtml('Você jogou', corDoJogador(view, view.youId))
      : nomeIdHtml(view, a.playerId) + ' jogou';
    return '<section class="centro">' +
      '<div class="centro-rotulo">' + dono + '</div>' +
      '<div class="centro-cartas">' + a.cards.map(function (c) {
        return cartaHtml(c, { classe: 'na-mesa',
          declared: c.declared });
      }).join('') + '</div>' +
      '<span class="formacao-nome">' +
      esc(formacaoTexto(formacaoAtiva(view))) + '</span>' +
      (a.insuperavel
        ? '<span class="insuperavel-selo" role="status">' +
          'Insuperável — ' +
          (a.playerId === view.youId
            ? 'você ganhou a disputa'
            : nomeIdHtml(view, a.playerId) + ' ganhou a disputa') +
          '</span>'
        : '') +
      '</section>';
  }
  /* seleção atual -> formação (ou null) e se pode jogar */
  function selecaoFormacao(view) {
    if (!ui.selecionadas.length) return null;
    var declarados = ui.selecionadas.map(function (s) {
      return s.declared;
    });
    if (declarados.some(function (d) { return d == null; })) return null;
    return classifyFormation(declarados);
  }
  /* a seleção usa TODAS as cartas de dentro? Apresentar esvazia
     a Panela e vence a rodada — libera a abertura com Escalada */
  function selecaoEsvazia(view) {
    return !!(view && view.you && ui.selecionadas.length &&
      ui.selecionadas.length === view.you.dentro.length);
  }
  function podeJogar(view) {
    if (!view || view.phase !== 'playing' ||
        view.currentId !== view.youId ||
        ativaInsuperavel(view)) {
      return false;
    }
    var f = selecaoFormacao(view);
    return !!f && superaFormacao(f, view.active, view.escalada,
      selecaoEsvazia(view));
  }
  function minhaVez(view) {
    return view.phase === 'playing' && view.currentId === view.youId;
  }
  /* área da frente: cartas escolhidas lá em cima, visíveis;
     arrastar uma pra baixo desiste e ela volta pro leque */

  /* Curinga escolhido: sem selo na carta (a legenda da
     formação embaixo já diz; sem declarar, pulsa convidando
     o toque). Tocar abre UM pop-up com
     todos os curingas escolhidos (abas/miniaturas), barrinha
     horizontal numerada opção A pra declarar cada um, um OK
     só fecha e aplica; "Limpar este" desclica o aberto;
     ✕/fora fecha sem declarar (rascunho descartado). */
  function curingasEscolhidos(view) {
    var dentro = {};
    view.you.dentro.forEach(function (c) { dentro[c.uid] = c; });
    return ui.selecionadas.filter(function (sel) {
      return dentro[sel.uid] && dentro[sel.uid].nivel === 4;
    }).map(function (sel) {
      return { sel: sel, carta: dentro[sel.uid] };
    });
  }
  function abrirCuringaPopup(uid) {
    if (!ui.view || !minhaVez(ui.view) || ui.animando ||
        ui.foraAberta || ativaInsuperavel(ui.view)) return;
    var curingas = curingasEscolhidos(ui.view);
    if (!curingas.length) return;
    var rascunho = {};
    curingas.forEach(function (c) {
      rascunho[c.sel.uid] = c.sel.declared;
    });
    ui.curingaPopup = {
      atualUid: curingas.some(function (c) {
        return c.sel.uid === uid;
      }) ? uid : curingas[0].sel.uid,
      rascunho: rascunho
    };
    openModal(curingaPopupHtml(), 'modal-curinga');
  }
  function curingaPopupForma() {
    var pop = ui.curingaPopup;
    if (!pop || !ui.view) return { texto: '', supera: false };
    var declarados = ui.selecionadas.map(function (sel) {
      return sel.uid in pop.rascunho
        ? pop.rascunho[sel.uid] : sel.declared;
    });
    if (declarados.some(function (d) { return d == null; })) {
      return { texto: 'Declare o valor de cada carta escolhida',
        supera: false };
    }
    var f = classifyFormation(declarados);
    if (!f) {
      return { texto: 'Isso não é uma formação', supera: false };
    }
    if (superaFormacao(f, ui.view.active, ui.view.escalada,
        selecaoEsvazia(ui.view))) {
      return { texto: formacaoTexto(f) + ' ✓ supera',
        supera: true };
    }
    return { texto: !ui.view.active
      ? 'Com Escalada, quem abre a disputa começa com uma ' +
        'carta só.'
      : formacaoTexto(f) + ' não supera', supera: false };
  }
  function curingaPopupHtml() {
    var pop = ui.curingaPopup;
    var curingas = curingasEscolhidos(ui.view);
    var abas = curingas.map(function (c) {
      var v = pop.rascunho[c.sel.uid];
      return '<button type="button" class="curinga-aba' +
        (c.sel.uid === pop.atualUid ? ' ativa' : '') +
        (v != null ? ' declarada' : '') +
        '" data-action="curinga-aba" data-uid="' +
        esc(c.sel.uid) + '" aria-label="Curinga' +
        (v != null ? ', vale ' + v : ', sem declarar') + '">' +
        cartaHtml(c.carta, { classe: 'curinga-aba-carta',
          declared: v }) +
        '<span class="curinga-aba-rotulo">' +
        (v != null ? 'vale ' + v : '?') + '</span></button>';
    }).join('');
    var marcas = '';
    for (var n = 1; n <= 16; n++) {
      var pct = ((n - 1) / 15 * 100).toFixed(2);
      marcas += '<span class="curinga-marca" style="left:' + pct +
        '%"></span><span class="curinga-marca-num" style="left:' +
        pct + '%">' + n + '</span>';
    }
    var atual = pop.rascunho[pop.atualUid];
    var pctAtual = atual == null ? 0 : (atual - 1) / 15 * 100;
    var forma = curingaPopupForma();
    return '<button type="button" class="curinga-fechar" ' +
      'data-action="curinga-fechar" aria-label="Fechar sem ' +
      'declarar">✕</button>' +
      '<h2>Valor do curinga</h2>' +
      '<div class="curinga-abas">' + abas + '</div>' +
      '<div class="curinga-num-grande" aria-hidden="true">' +
      (atual == null ? '?' : atual) + '</div>' +
      '<p class="curinga-forma' + (forma.supera ? '' : ' nao') +
      '" role="status">' + esc(forma.texto) + '</p>' +
      '<div class="curinga-barra" role="slider" tabindex="0" ' +
      'aria-label="Valor do curinga, de 1 a 16" ' +
      'aria-valuemin="1" aria-valuemax="16"' +
      (atual != null ? ' aria-valuenow="' + atual + '"' : '') +
      '><span class="curinga-trilho"></span>' +
      '<span class="curinga-preenchido" style="width:' +
      pctAtual + '%"></span>' + marcas +
      '<span class="curinga-bolinha" style="left:' + pctAtual +
      '%">' + (atual == null ? '?' : atual) + '</span></div>' +
      '<div class="curinga-extremos" aria-hidden="true">' +
      '<span>1</span><span>16</span></div>' +
      '<div class="curinga-acoes">' +
      '<button type="button" class="botao fantasma ' +
      'curinga-limpar" data-action="curinga-limpar">' +
      'Limpar este</button>' +
      '<button type="button" class="botao curinga-ok" ' +
      'data-action="curinga-ok">OK</button></div>';
  }
  /* redesenha só o miolo do pop-up (arrasto na barrinha não
     recria o modal nem perde o gesto) */
  function desenharCuringaPopup() {
    if (!ui.curingaPopup) return;
    var caixa = $modal.querySelector('.modal-caixa');
    if (caixa) caixa.innerHTML = curingaPopupHtml();
  }
  function escolhidasHtml(view) {
    if (!minhaVez(view) && !ui.selecionadas.length) return '';
    var dentro = {};
    view.you.dentro.forEach(function (c) { dentro[c.uid] = c; });
    var cartas = ui.selecionadas.filter(function (s) {
      return dentro[s.uid];
    });
    var miolo = cartas.length
      ? cartas.map(function (s, j) {
          var giro = (j - (cartas.length - 1) / 2) * 4;
          var curinga = dentro[s.uid].nivel === 4 &&
            minhaVez(view) && !ativaInsuperavel(view);
          return cartaHtml(dentro[s.uid], {
            classe: 'escolhida' + (curinga
              ? ' curinga-escolhida' +
                (s.declared == null ? ' sem-declarar' : '')
              : ''),
            selecionada: true,
            declared: s.declared,
            extraAttrs: ' style="transform:rotate(' + giro +
              'deg);z-index:' + (10 + j) + '"' +
              (curinga
                ? ' tabindex="0" role="button" aria-label="' +
                  'Curinga' + (s.declared != null
                    ? ' vale ' + s.declared : ' sem declarar') +
                  ' — toque para declarar o valor"'
                : '')
          });
        }).join('')
      : '<div class="escolhidas-vazio" aria-hidden="true">' +
        (ativaInsuperavel(view) ? '' : '↑') + '</div>';
    /* Jogar ao lado das cartas escolhidas (não mais embaixo):
       fica claro que é pra jogar aquilo. Habilitado só quando a
       formação supera; demorando, pisca aos 10/20/30s e para —
       o relógio conta desde que a escolha ficou jogável, mudar a
       escolha reinicia, e o delay negativo faz o redesenho retomar
       a fase sem reiniciar nem repetir piscada. */
    var jogavel = minhaVez(view) && cartas.length && podeJogar(view);
    var assinatura = jogavel
      ? ui.selecionadas.map(function (x) {
          return x.uid + ':' + x.declared;
        }).join('|') + '#' + (view.active
          ? view.active.cards.map(function (c) {
              return c.uid;
            }).join(',')
          : 'abertura')
      : '';
    if (!jogavel) {
      ui.jogarDesde = 0;
      ui.jogarAssinatura = '';
    } else if (assinatura !== ui.jogarAssinatura) {
      ui.jogarAssinatura = assinatura;
      ui.jogarDesde = Date.now();
    }
    var atrasoJogar = ui.jogarDesde
      ? -((Date.now() - ui.jogarDesde) / 1000) : 0;
    var botaoJogar = minhaVez(view) && cartas.length &&
        !ativaInsuperavel(view)
      ? '<button type="button" class="botao jogar ao-lado' +
        (jogavel ? ' piscando' : '') + '" data-action="jogar"' +
        (jogavel ? '' : ' disabled') +
        (jogavel
          ? ' style="animation-delay:' + atrasoJogar.toFixed(3) + 's"'
          : '') + '>Jogar</button>'
      : '';
    return '<section class="escolhidas-wrap" ' +
      'aria-label="Cartas escolhidas">' +
      '<div class="escolhidas">' + miolo + '</div>' +
      botaoJogar + '</section>';
  }
  function declararHtml(view) {
    /* declarar um dos dois valores impressos (Nível 3), em chips
       liga/desliga sem rótulo de nível; o curinga declara na
       pop-up do curinga (abrirCuringaPopup) */
    var partes = [];
    ui.selecionadas.forEach(function (s) {
      var carta = view.you.dentro.filter(function (c) {
        return c.uid === s.uid;
      })[0];
      if (!carta || carta.nivel !== 3) return;
      var opcoes = cardValues(carta.idx).n3;
      partes.push('<span class="declarar-grupo">' +
        '<span class="declarar-rotulo">' +
        'Declarar:' +
        '</span>' +
        opcoes.map(function (valor) {
          return '<button type="button" class="declarar-opcao' +
            (s.declared === valor ? ' escolhida' : '') +
            '" data-action="declarar" data-uid="' + esc(s.uid) +
            '" data-valor="' + valor + '" aria-pressed="' +
            (s.declared === valor ? 'true' : 'false') + '">' + valor +
            '</button>';
        }).join('') + '</span>');
    });
    return partes.length
      ? '<div class="declarar-linha">' + partes.join('') + '</div>' : '';
  }
  /* geometria do leque da prévia: arco contido na tela — a carta
     da esquerda e a da direita nunca saem nem somem */
  function geometriaLeque(n) {
    var meio = (n - 1) / 2;
    var largura = Math.min(window.innerWidth, 480) - 24;
    var alturaVis = window.visualViewport
      ? window.visualViewport.height : window.innerHeight;
    var cartaW = Math.min(largura * 0.33, 150, alturaVis * 0.18);
    var cartaH = cartaW * 2079 / 1488;
    var passoAng = n > 1 ? Math.min(5.5, 22 / (n - 1)) : 0;
    var angMax = Math.abs(meio) * passoAng;
    var giro = 0.62 * cartaH * Math.sin(angMax * Math.PI / 180);
    var passo = 0;
    if (n > 1) {
      var cabe = (largura / 2 - 4 - cartaW / 2 - giro) /
        Math.abs(meio);
      passo = Math.max(18, Math.min(46, cabe));
    }
    return { meio: meio, passo: passo, passoAng: passoAng,
      cartaW: cartaW, cartaH: cartaH };
  }
  function posicaoLeque(i, n, selecionada) {
    var g = geometriaLeque(n), d = i - g.meio;
    var ang = d * g.passoAng;
    var sobe = Math.abs(d) * Math.abs(d) * 2.2 +
      (selecionada ? 30 : 0);
    return 'translateX(calc(-50% + ' + (d * g.passo).toFixed(1) +
      'px)) translateY(' + (-sobe).toFixed(1) + 'px) rotate(' +
      ang.toFixed(1) + 'deg)' + (selecionada ? ' scale(1.04)' : '');
  }
  function lequeCartas(view) {
    var escolhidas = {};
    ui.selecionadas.forEach(function (s) { escolhidas[s.uid] = true; });
    return view.you.dentro.filter(function (c) {
      return !escolhidas[c.uid];
    });
  }
  function voltouClasse(uid) {
    return (ui.voltouUid === uid || ui.voltouUids[uid]) &&
        Date.now() < ui.voltouAte ? ' voltou' : '';
  }
  function maoHtml(view) {
    var leque = lequeCartas(view);
    var cartas = leque.length
      ? leque.map(function (c, i) {
          return cartaHtml(c, {
            classe: 'na-mao' + voltouClasse(c.uid),
            extraAttrs: ' data-zona="dentro" style="transform:' +
              posicaoLeque(i, leque.length, false) + ';z-index:' +
              (10 + i) + '"'
          });
        }).join('')
      : '<p class="mao-vazia no-leque">Nenhuma Pipoca dentro.</p>';
    /* cartas de fora em leque bem fechado ATRÁS da Panela */
    var fora = view.you.fora;
    var nFora = fora.length;
    var foraLeque = fora.map(function (c, i) {
      var d = i - (nFora - 1) / 2;
      var passoFora = nFora > 1 ? Math.min(12, 64 / (nFora - 1)) : 0;
      return cartaHtml(c, {
        classe: 'fora-atras',
        extraAttrs: ' style="left:calc(50% + ' +
          (d * passoFora).toFixed(1) + 'px);transform:translateX(-50%)' +
          ' translateY(' + (Math.abs(d) * Math.abs(d) * 2).toFixed(1) +
          'px) rotate(' + (d * 5).toFixed(1) + 'deg);z-index:' +
          (1 + Math.min(i, 7)) + '"'
      });
    }).join('');
    return '<div class="mao-leque-wrap"><div class="mao-leque">' + cartas +
      '</div></div>' +
      '<div class="panela-zona">' +
      '<div class="fora-leque" aria-hidden="true">' + foraLeque +
      '</div>' +
      '<button type="button" class="panela-carta' +
      (nFora ? ' com-fora' : '') + '" data-action="abrir-fora" ' +
      'aria-label="Panela' + (view.you.star ? ' com estrela' : '') +
      ' — toque para ver as cartas de fora">' +
      panelaImgHtml(view.you.star) + '</button></div>';
  }
  function panelaImgHtml(comEstrela) {
    var dados = cartasImg();
    var src = dados ? (comEstrela ? dados.panelaCom : dados.panelaSem)
      : null;
    return (src ? '<img class="carta-img" src="' + src +
        '" alt="" draggable="false">'
      : '<span class="carta-sem-img">Panela' +
        (comEstrela ? ' ★' : '') + '</span>') +
      (comEstrela ? '<span class="panela-estrela">★</span>' : '');
  }
  /* cartas de fora à frente: abrem animadas em leque igual ao da
     mão, com tudo atrás apagado. Escolher traz de volta (no passe);
     tocar fora fecha. Curinga nunca volta: aparece apagado. */
  function foraFrenteHtml(view) {
    if (!ui.foraAberta || !view.you || !view.you.fora.length) {
      return '<div class="fora-frente" data-action="fechar-fora" ' +
        'aria-hidden="true"></div>';
    }
    var fora = view.you.fora;
    var elegiveis = {};
    var opcoes = view.passOptions;
    if (ui.foraModo === 'passar' && opcoes && opcoes.tipo === 'volta') {
      opcoes.uids.forEach(function (uid) { elegiveis[uid] = true; });
    }
    var podeVoltar = ui.foraModo === 'passar' && minhaVez(view);
    var dica = podeVoltar
      ? 'Toque na carta que volta para a Panela'
      : 'Cartas fora da Panela';
    var cartas = fora.map(function (c, i) {
      var elegivel = !podeVoltar || elegiveis[c.uid];
      var d = i - (fora.length - 1) / 2;
      var inicial = ui.foraAnimou
        ? 'transform:' + posicaoLeque(i, fora.length, false)
        : 'transition:none;opacity:0;transform:translateX(calc(-50% + ' +
          (d * 10).toFixed(1) + 'px)) translateY(86px) rotate(' +
          (d * 3).toFixed(1) + 'deg) scale(.52)';
      return cartaHtml(c, {
        classe: 'fora-frente-carta' + (elegivel ? '' : ' inelegivel'),
        acao: 'carta-fora',
        extraAttrs: ' style="' + inicial + ';z-index:' + (10 + i) +
          '" data-indice="' + i + '"'
      });
    }).join('');
    return '<div class="fora-frente aberta" data-action="fechar-fora" ' +
      'role="dialog" aria-label="Cartas de fora da Panela">' +
      '<div class="fora-frente-dica">' + dica + '</div>' +
      '<div class="fora-frente-cartas">' + cartas + '</div></div>';
  }
  function animarAberturaFora() {
    if (!ui.foraAberta || ui.foraAnimou) return;
    ui.foraAnimou = true;
    var els = document.querySelectorAll('.fora-frente-carta');
    var n = els.length;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        Array.prototype.forEach.call(els, function (el, i) {
          el.style.transition = 'transform .48s ' +
            'cubic-bezier(.22,1.15,.36,1) ' + (i * 45) +
            'ms,opacity .3s ease ' + (i * 45) + 'ms';
          el.style.opacity = '1';
          el.style.transform = posicaoLeque(i, n, false);
        });
      });
    });
  }
  /* retângulo REAL da carta (sem o giro): getBoundingClientRect de
     carta girada no leque devolve a caixa envolvente — mais larga e
     mais baixa que a carta — e usar esse tamanho cortava a borda
     branca em cima e embaixo ao segurar/arrastar. O centro vem da
     caixa envolvente (é o mesmo), o tamanho vem do layout. */
  function retanguloCarta(el) {
    var r = el.getBoundingClientRect();
    var w = el.offsetWidth || r.width;
    var h = el.offsetHeight || r.height;
    var cx = r.left + r.width / 2;
    var cy = r.top + r.height / 2;
    return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
  }
  /* carta flutuando à frente: sai do leque animada, um pouco maior,
     sem esconder o fundo; arrastar pra cima escolhe, pra baixo
     desiste, tocar fora volta */
  function evidenciaHtml(view) {
    if (!ui.evidenciaUid || !view.you) return '';
    var carta = view.you.dentro.filter(function (c) {
      return c.uid === ui.evidenciaUid;
    })[0];
    if (!carta) return '';
    var dica = ativaInsuperavel(view) && minhaVez(view)
      ? 'Formação insuperável — não dá para jogar por cima' +
        '<small>toque fora para voltar</small>'
      : minhaVez(view)
        ? 'Arraste para cima para escolher' +
          '<small>para baixo para desistir · toque fora para voltar</small>'
        : 'Toque fora para voltar';
    return '<div class="evidencia" data-action="fechar-evidencia" ' +
      'role="dialog" aria-label="Carta em evidência">' +
      '<div class="evidencia-carta-wrap">' +
      cartaHtml(carta, {
        classe: 'em-evidencia' + voltouClasse(carta.uid)
      }) + '</div>' +
      '<p class="evidencia-dica">' + dica + '</p></div>';
  }
  function animarEvidencia() {
    var origem = ui.evidenciaOrigem;
    if (!origem) return;
    ui.evidenciaOrigem = null;
    var el = document.querySelector('.carta.em-evidencia');
    if (!el) return;
    var destino = retanguloCarta(el);
    var dx = (origem.left + origem.width / 2) -
      (destino.left + destino.width / 2);
    var dy = (origem.top + origem.height / 2) -
      (destino.top + destino.height / 2);
    var escala = origem.width / destino.width;
    el.style.transition = 'none';
    el.style.transform = 'translate(' + dx + 'px,' + dy +
      'px) scale(' + escala + ') rotate(' + (origem.angulo || 0) +
      'deg)';
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        el.style.transition =
          'transform .38s cubic-bezier(.22,1.2,.36,1)';
        el.style.transform = 'none';
      });
    });
  }
  function fimHtml(view) {
    if (view.phase === 'roundEnd') {
      var vencedor = view.roundWinnerId;
      var souVencedor = view.youId === vencedor;
      return '<section class="fim-rodada">' +
        '<p class="fim-titulo">' + nomeIdHtml(view, vencedor) +
        ' venceu a rodada! <span class="estrela">★</span></p>' +
        (souVencedor ? '' :
          '<p class="legenda">Aguardando ' +
          nomeIdHtml(view, vencedor) +
          ' iniciar a nova rodada</p>') +
        (souVencedor
          ? '<button type="button" class="botao grande" ' +
            'data-action="proxima-rodada">Nova rodada</button>'
          : '') +
        '</section>';
    }
    if (view.phase === 'matchEnd') {
      return '<section class="fim-rodada">' +
        '<p class="fim-titulo">🏆 ' +
        nomeIdHtml(view, view.matchWinnerId) +
        ' venceu a partida!</p>' +
        '<p class="legenda">Duas rodadas vencidas — a Panela é ' +
        'dele(a).</p>' +
        '<button type="button" class="botao grande" ' +
        'data-action="nova-partida">Nova partida</button>' +
        '</section>';
    }
    return '';
  }
  /* Só o essencial: nada de "Supere..." / "Escolha até 3" /
     "pode jogar" — a carta no centro e o botão Jogar já dizem.
     Fica só o aviso que explica por que NÃO dá pra jogar. O <p>
     vazio mantém a altura, pra mesa não pular quando o aviso vem. */
  function statusHtml(view) {
    if (!minhaVez(view)) return '<p class="acoes-dica"></p>';
    var f = selecaoFormacao(view);
    var ativa = formacaoAtiva(view);
    var dica = '';
    if (ativaInsuperavel(view)) {
      var opcoesPassar = view.passOptions || { tipo: 'nada' };
      dica = apresentandoInsuperavel(view)
        ? 'Formação insuperável: ' +
          nomeIdHtml(view, view.active.playerId) +
          ' ganhou a disputa.'
        : opcoesPassar.tipo === 'volta'
          ? 'Você passa: escolha a carta de fora que volta ' +
            'para a Panela.'
          : opcoesPassar.tipo === 'estoura'
            ? 'Você passa: escolha uma carta de dentro ' +
              'para estourar.'
            : 'Você passa sem trazer carta.';
    } else if (!view.you.dentro.length) {
      dica = 'Sem Pipoca dentro: você só pode passar.';
    } else if (ui.selecionadas.length && !f &&
        !ui.selecionadas.some(function (s) {
          return s.declared == null;
        })) {
      /* falta declarar valor não é frase daqui: essa linha fica
         por baixo das cartas do leque — o aviso virou pílula
         flutuante que aparece a cada 10s e some
         (declararAvisoHtml) */
      dica = '<span class="fraco">Isso não é uma formação</span>';
    } else if (f && !ativa && view.escalada && f.qtd > 1 &&
        !selecaoEsvazia(view)) {
      dica = 'Com Escalada, quem abre a disputa começa com ' +
        'uma carta só.';
    } else if (f && ativa &&
        !superaFormacao(f, ativa, view.escalada,
          selecaoEsvazia(view))) {
      dica = '<span class="fraco">' + esc(formacaoTexto(f)) +
        ' não supera o ' +
        esc(formacaoTexto(ativa).toLowerCase()) + '</span>';
    }
    return '<p class="acoes-dica">' + dica + '</p>';
  }
  /* Jogar fica ao lado das escolhidas; Passar fica no topo,
     na linha da rodada/vez (linhaVezHtml) */
  /* Sem borda na tela na vez (saiu na v20): só o "Sua vez"
     maior pulsando no topo. Aqui fica só o relógio da fase do
     pulso, pra redesenho não reiniciar a animação. */
  function atualizarVez() {
    var ativa = !!(ui.role && ui.view && minhaVez(ui.view));
    if (ativa === ui.vezAtiva) return;
    ui.vezAtiva = ativa;
    ui.vezDesde = ativa ? Date.now() : 0;
  }
  /* Aviso de declarar valor: pílula flutuante visível (não fica
     por baixo das cartas), aparece e some a cada 10 segundos
     enquanto houver carta escolhida sem valor declarado. O
     relógio fica fora do redesenho (delay negativo retoma a
     fase); mudar o conjunto sem valor reinicia e mostra já. */
  function declararAvisoHtml(view) {
    var pendentes = minhaVez(view)
      ? ui.selecionadas.filter(function (s) {
          return s.declared == null;
        })
      : [];
    if (!pendentes.length) {
      ui.declararDesde = 0;
      ui.declararAssinatura = '';
      return '';
    }
    var assinatura = pendentes.map(function (s) {
      return s.uid;
    }).join('|');
    if (assinatura !== ui.declararAssinatura) {
      ui.declararAssinatura = assinatura;
      ui.declararDesde = Date.now();
    }
    var atraso = -(((Date.now() - ui.declararDesde) % 10000) / 1000);
    return '<p class="declarar-aviso" role="status" ' +
      'style="animation-delay:' + atraso.toFixed(3) + 's">' +
      'Declare o valor da carta escolhida</p>';
  }
  function renderGame() {
    document.body.classList.add('na-mesa');
    ajustarTelaVisivel();
    var view = ui.view;
    prepararInsuperavel(view);
    atualizarVez();
    $app.innerHTML =
      '<section class="mesa">' +
      linhaVezHtml(view) +
      formacaoAtivaHtml(view) +
      fimHtml(view) +
      escolhidasHtml(view) +
      (minhaVez(view) && !ativaInsuperavel(view)
        ? declararHtml(view) : '') +
      statusHtml(view) +
      maoHtml(view) +
      '</section>' +
      declararAvisoHtml(view) +
      foraFrenteHtml(view) +
      evidenciaHtml(view);
    animarAberturaFora();
    animarEvidencia();
  }
  function render() {
    if (ui.vencedorEl &&
        (!ui.view || ui.view.phase !== 'matchEnd')) {
      fecharVencedor();
    }
    atualizarVez();
    /* não redesenha no meio de um arrasto (ação remota/presença):
       o gesto termina e o próximo render mostra o estado novo */
    if (typeof arrasto !== 'undefined' &&
        (arrasto || arrastoEv || arrastoEsc)) {
      ui.renderPendente = true;
      return;
    }
    ui.renderPendente = false;
    atualizarBolinhaStatus();
    atualizarBotoesCabecalho();
    if (ui.conviteAberto && $modal.classList.contains('aberto')) {
      openInviteModal(true);
    }
    if (!ui.role || !ui.view) return renderHome();
    if (ui.view.phase === 'lobby') return renderLobby();
    return renderGame();
  }
  /* Convite sempre na sala; Placar só existe quando alguém já
     ganhou uma rodada (tem estrela) */
  function atualizarBotoesCabecalho() {
    var convite = document.getElementById('convite-botao');
    var placar = document.getElementById('placar-botao');
    var naMesa = !!(ui.role && ui.view && ui.view.phase !== 'lobby');
    if (convite) convite.classList.toggle('oculta', !naMesa);
    var temEstrela = naMesa && ui.view.players.some(function (p) {
      return p.star;
    });
    if (placar) {
      placar.classList.toggle('oculta', !temEstrela);
      if (temEstrela && !ui.placarVisivel) {
        placar.classList.remove('surgiu');
        void placar.offsetWidth;
        placar.classList.add('surgiu');
      }
    }
    ui.placarVisivel = !!temEstrela;
  }
  function abrirPlacar() {
    var view = ui.view;
    if (!view) return;
    var linhas = view.players.map(function (p) {
      return '<p class="placar-linha">' + colorDotHtml(p, view) +
        nomeDeHtml(p) +
        (p.star ? ' <span class="estrela">★</span>' : '') +
        (p.id === view.youId ? ' (você)' : '') +
        (p.isCurrent ? ' <span class="vez-marca">vez</span>' : '') +
        (p.connected ? ''
          : ' <span class="desconectado">desconectado</span>') +
        '</p>';
    }).join('');
    openModal('<h2>Placar</h2>' + linhas +
      '<p class="legenda">Quem ganhar a segunda rodada vence a ' +
      'partida.</p>' +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Fechar</button>');
  }
  function abrirMenuJogo() {
    if (!ui.role || !ui.view) { abrirRegras(); return; }
    openModal('<h2>Pipoca</h2>' +
      (ui.view.escalada
        ? '<p class="escalada-selo">Escalada ligada</p>' : '') +
      '<button class="botao" data-action="regras">Como jogar</button>' +
      '<button class="botao fantasma" data-action="sair">' +
      'Sair da sala</button>' +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Fechar</button>');
  }

  /* Passar: com carta elegível fora, as de fora abrem em leque à
     frente (fundo apagado) pra escolher a que volta — tocar nela
     conclui o passe. Sem elegível, modal pra estourar uma de
     dentro ou confirmar o passe sem trazer nada. */
  function abrirFora(modo) {
    var view = ui.view;
    if (!view || !view.you || ui.animando || ui.evidenciaUid) return;
    if (modo === 'passar' && apresentandoInsuperavel(view)) return;
    if (!view.you.fora.length) {
      toast('Nenhuma carta fora da Panela');
      return;
    }
    devolverEscolhidas();
    ui.foraAberta = true;
    ui.foraModo = modo;
    ui.foraAnimou = false;
    render();
  }
  function fecharFora() {
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    render();
  }
  function tocarFora(uid) {
    var view = ui.view;
    if (!view || !ui.foraAberta) return;
    if (ui.foraModo !== 'passar' || !minhaVez(view)) {
      fecharFora();
      return;
    }
    var opcoes = view.passOptions || { tipo: 'nada', uids: [] };
    if (opcoes.tipo !== 'volta' || opcoes.uids.indexOf(uid) === -1) {
      return; // curinga nunca volta
    }
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.selecionadas = [];
    limparVoltou();
    doAction({ type: 'pass', voltaUid: uid });
  }
  function abrirPassar() {
    var view = ui.view;
    if (!view || view.currentId !== view.youId) return;
    if (apresentandoInsuperavel(view)) return;
    var opcoes = view.passOptions || { tipo: 'nada', uids: [] };
    if (opcoes.tipo === 'volta') { abrirFora('passar'); return; }
    var titulo = ativaInsuperavel(view)
      ? 'Formação insuperável'
      : view.active
        ? 'Passar e encerrar a disputa?'
        : 'Passar a abertura?';
    var explicacao = ativaInsuperavel(view)
      ? nomeIdHtml(view, view.active.playerId) +
        ' ganhou a disputa com a trinca de 16. Você passa: ' +
        'a formação dele(a) vai para fora da Panela dele(a), sem ' +
        'mudar de nível.'
      : view.active
        ? 'A formação de ' + nomeIdHtml(view, view.active.playerId) +
          ' fica: aquelas cartas vão para fora da Panela dele(a), sem ' +
          'mudar de nível.'
        : 'Você não tem Pipoca dentro para abrir.';
    var escolha = '';
    if (opcoes.tipo === 'estoura') {
      escolha = '<p class="legenda">Sem carta elegível fora, escolha ' +
        'uma de <strong>dentro</strong> para estourar:</p>' +
        '<div class="escolha-cartas">' +
        view.you.dentro.map(function (c) {
          return cartaHtml(c, { classe: 'escolhivel',
            acao: 'passar-estoura' });
        }).join('') + '</div>';
    } else {
      escolha = '<p class="legenda">Sem carta para voltar, você ' +
        'passa sem trazer nada.</p>' +
        '<button type="button" class="botao grande" ' +
        'data-action="passar-confirmar">Passar</button>';
    }
    openModal('<h2>' + titulo + '</h2>' +
      '<p class="legenda">' + explicacao + '</p>' + escolha +
      '<button type="button" class="botao fantasma" ' +
      'data-action="fechar-modal">Voltar</button>');
  }
  /* ---------- sair da sala (igual para todos) ---------- */
  function limparHashConvite() {
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (e) { /* ok */ }
  }
  function voltarAoInicio() {
    cancelCodeLookup();
    if (ui.buscaCodigo) ui.buscaCodigo.cancelada = true;
    stopRelay();
    ui.role = null; ui.view = null; ui.myId = null; ui.state = null;
    ui.peer = null;
    ui.pendingInvite = null;
    ui.inicioAberto = null; ui.codigoDigitado = '';
    ui.selecionadas = []; ui.evidenciaUid = null;
    ui.foraAberta = false; ui.foraModo = 'ver'; ui.animando = false;
    limparVoltou(); ui.ultimaAcaoHtml = ''; ui.placarVisivel = false;
    ui.insuperavelChave = ''; ui.insuperavelAte = 0;
    ui.insuperavelAbriu = '';
    ui.qrAberto = false;
    fecharVencedor();
    ui.ultimoEventoSeq = -1;
    limparHashConvite();
    closeModal();
    renderHome();
    verificarAtualizacao(true);
  }
  function confirmarSair() {
    var naSala = ui.view && ui.view.phase === 'lobby';
    openModal('<h2>Sair da sala?</h2>' +
      '<p class="legenda">' + (naSala
        ? 'Você sai da sala e os outros continuam nela. Pode entrar ' +
          'em outra sala ou criar a sua.'
        : 'Você volta à tela inicial e os outros continuam a ' +
          'partida. Se for a sua vez, ela espera você voltar pelo ' +
          'mesmo código.') + '</p>' +
      '<button class="botao alerta" data-action="confirmar-sair">' +
      'Sair</button>' +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Ficar</button>');
  }
  function sairDaSala() {
    var relay = ui.relay;
    var view = ui.view;
    var outrosPresentes = view && view.players.some(function (p) {
      return p.id !== ui.myId && p.connected;
    });
    if (ui.peer && ui.peer.joined && view && view.phase === 'lobby') {
      if (view.players.length > 1) {
        ui.peer.doAction({ type: 'removePlayer', targetId: ui.myId });
      }
      apagarPartidaSalva();
    }
    if (ui.peer) ui.peer.announceLeave();
    if (!outrosPresentes) clearRoomCode(relay);
    openModal('<h2>Saindo…</h2><p class="legenda">Um instante.</p>');
    setTimeout(function () {
      voltarAoInicio();
      toast('Você saiu da sala. Os outros continuam jogando.');
    }, relay && relay.mqtt && relay.mqtt.connected ? 600 : 50);
  }

  /* ---------- seleção e gestos da mão (prévia aprovada) ----------
   * Toque curto no leque: a carta sai animada e flutua à frente;
   * daí, arrastar pra cima escolhe (vai pra área da frente) e pra
   * baixo desiste. Segurar e já arrastar pra cima direto do leque
   * escolhe sem tocar antes. Arrastar de lado reordena, com o
   * contorno vazio mostrando onde ela fica se soltar agora; a
   * direção inicial decide o gesto, mudar de ideia troca o modo.
   * Carta escolhida lá em cima arrastada pra baixo volta pro leque. */
  function devolverEscolhidas() {
    ui.selecionadas = [];
  }
  function escolherCarta(uid) {
    var view = ui.view;
    if (!view || !minhaVez(view) || ativaInsuperavel(view)) {
      return false;
    }
    if (ui.selecionadas.some(function (s) { return s.uid === uid; })) {
      return false;
    }
    if (ui.selecionadas.length >= 3) {
      toast('No máximo 3 cartas');
      return false;
    }
    var carta = view.you.dentro.filter(function (c) {
      return c.uid === uid;
    })[0];
    if (!carta) return false;
    ui.selecionadas.push({ uid: uid, declared: fixedValue(carta) });
    limparVoltou();
    return true;
  }
  function cloneVoando(el) {
    var de = retanguloCarta(el);
    var clone = el.cloneNode(true);
    clone.classList.remove('arrastando', 'vai-escolher',
      'vai-desistir', 'vai-voltar');
    clone.classList.add('voando');
    clone.removeAttribute('data-action');
    clone.style.cssText = 'left:' + de.left + 'px;top:' + de.top +
      'px;width:' + de.width + 'px;height:' + de.height +
      'px;transform:none';
    document.body.appendChild(clone);
    return { clone: clone, de: de };
  }
  function voarClone(clone, destinoEl) {
    if (!destinoEl) { clone.remove(); ui.animando = false; return; }
    destinoEl.style.visibility = 'hidden';
    var para = retanguloCarta(destinoEl);
    requestAnimationFrame(function () {
      clone.style.transition = 'left .36s cubic-bezier(.3,.7,.3,1),' +
        'top .36s cubic-bezier(.3,.7,.3,1),width .36s ease,' +
        'height .36s ease,transform .36s ease';
      clone.style.left = para.left + 'px';
      clone.style.top = para.top + 'px';
      clone.style.width = para.width + 'px';
      clone.style.height = para.height + 'px';
      var m = /rotate\((-?[\d.]+)deg\)/.exec(
        destinoEl.style.transform || '');
      clone.style.transform = 'rotate(' + (m ? m[1] : 0) + 'deg)';
    });
    setTimeout(function () {
      clone.remove();
      destinoEl.style.visibility = '';
      ui.animando = false;
    }, 400);
  }
  function elDoLeque(uid) {
    return document.querySelector(
      '.mao-leque .carta.na-mao[data-uid="' + uid + '"]');
  }
  function elEscolhida(uid) {
    return document.querySelector(
      '.escolhidas .carta.escolhida[data-uid="' + uid + '"]');
  }
  /* fecha a flutuante voando até o destino (leque ou área da frente) */
  function fecharEvidencia(escolher) {
    var uid = ui.evidenciaUid;
    var flutuante = document.querySelector('.carta.em-evidencia');
    if (!uid || !flutuante) { ui.evidenciaUid = null; render(); return; }
    if (escolher && ui.selecionadas.length >= 3) {
      toast('No máximo 3 cartas');
      escolher = false;
    }
    var v = cloneVoando(flutuante);
    if (escolher) v.clone.classList.add('selecionada');
    ui.evidenciaUid = null;
    ui.animando = true;
    if (escolher) escolherCarta(uid);
    render();
    voarClone(v.clone, escolher ? elEscolhida(uid) : elDoLeque(uid));
  }
  function tocarCartaMao(uid, el) {
    var view = ui.view;
    if (!view || !view.you || ui.animando || ui.foraAberta) return;
    if (el) {
      var r = retanguloCarta(el);
      var m = /rotate\((-?[\d.]+)deg\)/.exec(el.style.transform || '');
      ui.evidenciaOrigem = { left: r.left, top: r.top,
        width: r.width, height: r.height,
        angulo: m ? parseFloat(m[1]) : 0 };
    }
    ui.evidenciaUid = uid;
    render();
  }
  function moverNaMao(uid, novoIndiceLeque) {
    var view = ui.view;
    if (!view || !view.you) return;
    var leque = lequeCartas(view).map(function (c) { return c.uid; });
    var de = leque.indexOf(uid);
    if (de === -1) return;
    leque.splice(de, 1);
    novoIndiceLeque = Math.max(0,
      Math.min(leque.length, novoIndiceLeque));
    leque.splice(novoIndiceLeque, 0, uid);
    var ordem = leque.concat(ui.selecionadas.map(function (s) {
      return s.uid;
    }));
    var atual = view.you.dentro.map(function (c) { return c.uid; });
    if (ordem.join(',') === atual.join(',')) { render(); return; }
    doAction({ type: 'reorder', dentro: ordem });
  }

  /* arrastar no leque: pra cima escolhe direto, de lado reordena
     com contorno vazio de destino */
  var arrasto = null;
  function alvoDoArrasto(centroX) {
    var n = lequeCartas(ui.view).length;
    var g = geometriaLeque(n);
    if (n < 2 || !g.passo) return arrasto.indice;
    var wrap = document.querySelector('.mao-leque-wrap');
    if (!wrap) return arrasto.indice;
    var r = wrap.getBoundingClientRect();
    var alvo = Math.round(g.meio +
      (centroX - (r.left + r.width / 2)) / g.passo);
    return Math.max(0, Math.min(n - 1, alvo));
  }
  function desenharDestino() {
    var leque = lequeCartas(ui.view);
    var n = leque.length;
    var ordem = leque.map(function (_, j) { return j; });
    ordem.splice(arrasto.indice, 1);
    ordem.splice(arrasto.alvo, 0, arrasto.indice);
    var filhos = document.querySelectorAll('.mao-leque .carta.na-mao');
    ordem.forEach(function (j, slot) {
      if (j === arrasto.indice || !filhos[j]) return;
      filhos[j].style.transform = posicaoLeque(slot, n, false);
      filhos[j].style.zIndex = 10 + slot;
    });
    if (arrasto.contorno) {
      arrasto.contorno.style.transform =
        posicaoLeque(arrasto.alvo, n, false);
    }
  }
  function ativarModoArrasto(modo) {
    var a = arrasto;
    if (!a || a.modo === modo) return;
    a.modo = modo;
    var leque = lequeCartas(ui.view);
    var filhos = document.querySelectorAll('.mao-leque .carta.na-mao');
    if (modo === 'escolher') {
      if (a.contorno) { a.contorno.remove(); a.contorno = null; }
      leque.forEach(function (c, j) {
        if (j === a.indice || !filhos[j]) return;
        filhos[j].style.transform = posicaoLeque(j, leque.length, false);
        filhos[j].style.zIndex = 10 + j;
      });
    } else {
      a.el.classList.remove('vai-escolher');
      if (!a.contorno) {
        a.contorno = document.createElement('div');
        a.contorno.className = 'contorno-destino';
        a.contorno.setAttribute('aria-hidden', 'true');
        var caixa = document.querySelector('.mao-leque');
        if (caixa) caixa.appendChild(a.contorno);
      }
      desenharDestino();
    }
  }
  function iniciarArrastoLeque(ev, el) {
    if (!ui.view || !ui.view.you || ui.animando || ui.foraAberta ||
        ui.evidenciaUid || arrasto) return;
    if (ev.button != null && ev.button !== 0) return;
    var uid = el.getAttribute('data-uid');
    var leque = lequeCartas(ui.view);
    var indice = -1;
    leque.forEach(function (c, i) { if (c.uid === uid) indice = i; });
    if (indice === -1) return;
    arrasto = { uid: uid, indice: indice, el: el, id: ev.pointerId,
      x0: ev.clientX, y0: ev.clientY, dx: 0, dy: 0, mx: 0, my: 0,
      w: 0, h: 0, alvo: indice, ativo: false, modo: null,
      contorno: null };
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoLeque);
    el.addEventListener('pointerup', soltarArrastoLeque);
    el.addEventListener('pointercancel', cancelarArrastoLeque);
  }
  function moverArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    var a = arrasto;
    a.mx = ev.clientX - a.x0;
    a.my = ev.clientY - a.y0;
    if (!a.ativo) {
      if (Math.hypot(a.mx, a.my) < 10) return;
      a.ativo = true;
      var r = retanguloCarta(a.el);
      a.dx = ev.clientX - r.left;
      a.dy = ev.clientY - r.top;
      a.w = r.width; a.h = r.height;
      a.el.classList.add('arrastando');
      a.el.style.width = a.w + 'px';
      a.el.style.height = a.h + 'px';
      a.el.style.zIndex = 80;
      ativarModoArrasto(minhaVez(ui.view) &&
        !ativaInsuperavel(ui.view) && a.my < 0 &&
        -a.my >= Math.abs(a.mx) ? 'escolher' : 'reordenar');
    } else if (a.modo === 'reordenar' && minhaVez(ui.view) &&
        !ativaInsuperavel(ui.view) &&
        a.my < -80 && -a.my > Math.abs(a.mx) * 1.2) {
      ativarModoArrasto('escolher');
    } else if (a.modo === 'escolher' && a.my > -25 &&
        Math.abs(a.mx) > 35) {
      a.alvo = alvoDoArrasto(ev.clientX - a.dx + a.w / 2);
      ativarModoArrasto('reordenar');
    }
    ev.preventDefault();
    a.el.style.left = (ev.clientX - a.dx) + 'px';
    a.el.style.top = (ev.clientY - a.dy) + 'px';
    if (a.modo === 'escolher') {
      a.el.style.transform = 'rotate(' +
        Math.max(-6, Math.min(6, a.mx * 0.03)) + 'deg) scale(1.05)';
      a.el.classList.toggle('vai-escolher',
        a.my < -55 && ui.selecionadas.length < 3);
      return;
    }
    a.el.style.transform = 'rotate(-2deg) scale(1.03)';
    var alvo = alvoDoArrasto(ev.clientX - a.dx + a.w / 2);
    if (alvo !== a.alvo) { a.alvo = alvo; desenharDestino(); }
  }
  function encerrarArrastoLeque(soltou) {
    var a = arrasto;
    arrasto = null;
    a.el.removeEventListener('pointermove', moverArrastoLeque);
    a.el.removeEventListener('pointerup', soltarArrastoLeque);
    a.el.removeEventListener('pointercancel', cancelarArrastoLeque);
    ui.suppressClickUntil = Date.now() + 400;
    if (!a.ativo) {
      if (soltou) tocarCartaMao(a.uid, a.el);
      return;
    }
    var escolher = soltou && a.modo === 'escolher' && a.my < -55 &&
      !ativaInsuperavel(ui.view) && ui.selecionadas.length < 3;
    if (soltou && a.modo === 'escolher' && a.my < -55 && !escolher) {
      toast('No máximo 3 cartas');
    }
    var v = cloneVoando(a.el);
    if (escolher) v.clone.classList.add('selecionada');
    ui.animando = true;
    if (escolher) {
      escolherCarta(a.uid);
      render();
      voarClone(v.clone, elEscolhida(a.uid));
    } else if (soltou && a.modo === 'reordenar' &&
        a.alvo !== a.indice) {
      /* reordena pelo motor; a carta voa até o novo lugar */
      moverNaMao(a.uid, a.alvo);
      voarClone(v.clone, elDoLeque(a.uid));
    } else {
      render();
      voarClone(v.clone, elDoLeque(a.uid));
    }
  }
  function soltarArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    encerrarArrastoLeque(true);
  }
  function cancelarArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    if (!arrasto.ativo) { arrasto = null; return; }
    encerrarArrastoLeque(false);
  }

  /* arrastar a carta flutuante: pra cima escolhe, pra baixo desiste */
  var arrastoEv = null;
  function iniciarArrastoEvidencia(ev, el) {
    if (ui.animando || arrastoEv) return;
    if (ev.button != null && ev.button !== 0) return;
    ev.stopPropagation();
    arrastoEv = { el: el, id: ev.pointerId, x0: ev.clientX,
      y0: ev.clientY, dx: 0, dy: 0 };
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoEvidencia);
    el.addEventListener('pointerup', soltarArrastoEvidencia);
    el.addEventListener('pointercancel', cancelarArrastoEvidencia);
  }
  function dicaEvidencia(texto) {
    var dica = document.querySelector('.evidencia-dica');
    if (dica && dica.firstChild) dica.firstChild.textContent = texto;
  }
  function moverArrastoEvidencia(ev) {
    if (!arrastoEv || ev.pointerId !== arrastoEv.id) return;
    var a = arrastoEv;
    a.dx = ev.clientX - a.x0;
    a.dy = ev.clientY - a.y0;
    ev.preventDefault();
    a.el.style.transition = 'none';
    a.el.style.transform = 'translate(' + (a.dx * 0.45) + 'px,' +
      a.dy + 'px) rotate(' +
      Math.max(-6, Math.min(6, a.dx * 0.03)) + 'deg)';
    var pode = minhaVez(ui.view) && !ativaInsuperavel(ui.view);
    a.el.classList.toggle('vai-escolher', pode && a.dy < -45);
    a.el.classList.toggle('vai-desistir', a.dy > 45);
    if (pode && a.dy < -45) {
      dicaEvidencia('Solte para escolher esta carta');
    } else if (a.dy > 45) {
      dicaEvidencia('Solte para desistir dela');
    } else if (pode) {
      dicaEvidencia('Arraste para cima para escolher');
    }
  }
  function encerrarArrastoEvidencia() {
    var a = arrastoEv;
    arrastoEv = null;
    a.el.removeEventListener('pointermove', moverArrastoEvidencia);
    a.el.removeEventListener('pointerup', soltarArrastoEvidencia);
    a.el.removeEventListener('pointercancel', cancelarArrastoEvidencia);
    ui.suppressClickUntil = Date.now() + 400;
    return a;
  }
  function soltarArrastoEvidencia(ev) {
    if (!arrastoEv || ev.pointerId !== arrastoEv.id) return;
    var a = encerrarArrastoEvidencia();
    if (minhaVez(ui.view) && !ativaInsuperavel(ui.view) &&
        a.dy < -55) fecharEvidencia(true);
    else if (a.dy > 55) fecharEvidencia(false);
    else {
      a.el.classList.remove('vai-escolher', 'vai-desistir');
      a.el.style.transition =
        'transform .28s cubic-bezier(.22,1.2,.36,1)';
      a.el.style.transform = 'none';
      if (ui.renderPendente) { render(); return; }
      if (minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
        dicaEvidencia('Arraste para cima para escolher');
      }
    }
  }
  function cancelarArrastoEvidencia(ev) {
    if (!arrastoEv || ev.pointerId !== arrastoEv.id) return;
    var a = encerrarArrastoEvidencia();
    a.el.classList.remove('vai-escolher', 'vai-desistir');
    a.el.style.transition = 'transform .28s ease';
    a.el.style.transform = 'none';
  }

  /* carta escolhida lá em cima: arrastar pra baixo desiste */
  var arrastoEsc = null;
  function iniciarArrastoEscolhida(ev, el) {
    if (!ui.view || !minhaVez(ui.view) || ui.animando ||
        ui.foraAberta || arrastoEsc) return;
    if (ev.button != null && ev.button !== 0) return;
    arrastoEsc = { uid: el.getAttribute('data-uid'), el: el,
      id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, dx: 0, dy: 0 };
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoEscolhida);
    el.addEventListener('pointerup', soltarArrastoEscolhida);
    el.addEventListener('pointercancel', cancelarArrastoEscolhida);
  }
  function moverArrastoEscolhida(ev) {
    if (!arrastoEsc || ev.pointerId !== arrastoEsc.id) return;
    var a = arrastoEsc;
    a.dx = ev.clientX - a.x0;
    a.dy = ev.clientY - a.y0;
    ev.preventDefault();
    a.el.style.transition = 'none';
    a.el.style.zIndex = 70;
    a.el.style.transform = 'translate(' + (a.dx * 0.45) + 'px,' +
      Math.max(0, a.dy) + 'px) rotate(' +
      Math.max(-6, Math.min(6, a.dx * 0.03)) + 'deg)';
    a.el.classList.toggle('vai-voltar', a.dy > 45);
  }
  function encerrarArrastoEscolhida() {
    var a = arrastoEsc;
    arrastoEsc = null;
    a.el.removeEventListener('pointermove', moverArrastoEscolhida);
    a.el.removeEventListener('pointerup', soltarArrastoEscolhida);
    a.el.removeEventListener('pointercancel',
      cancelarArrastoEscolhida);
    ui.suppressClickUntil = Date.now() + 400;
    return a;
  }
  function soltarArrastoEscolhida(ev) {
    if (!arrastoEsc || ev.pointerId !== arrastoEsc.id) return;
    var a = encerrarArrastoEscolhida();
    if (a.dy > 55) {
      var v = cloneVoando(a.el);
      ui.selecionadas = ui.selecionadas.filter(function (s) {
        return s.uid !== a.uid;
      });
      ui.animando = true;
      render();
      voarClone(v.clone, elDoLeque(a.uid));
    } else if (Math.abs(a.dx) < 7 && Math.abs(a.dy) < 7 &&
        a.el.classList.contains('curinga-escolhida')) {
      render();
      abrirCuringaPopup(a.uid); /* toque no curinga: pop-up */
    } else {
      render();
    }
  }
  function cancelarArrastoEscolhida(ev) {
    if (!arrastoEsc || ev.pointerId !== arrastoEsc.id) return;
    encerrarArrastoEscolhida();
    render();
  }

  /* barrinha do pop-up do curinga: arrastar/tocar declara o
     valor do curinga aberto (rascunho; OK aplica tudo) */
  var arrastoBarra = null;
  function valorBarraCuringa(ev, barra) {
    var r = barra.getBoundingClientRect();
    var p = Math.min(1, Math.max(0,
      (ev.clientX - r.left) / r.width));
    return Math.round(p * 15) + 1;
  }
  function reatarBarraCuringa(ev) {
    var nova = $modal.querySelector('.curinga-barra');
    if (!nova) return;
    arrastoBarra.el = nova;
    try { nova.setPointerCapture(ev.pointerId); }
    catch (e) { /* ok */ }
    nova.addEventListener('pointermove', moverBarraCuringa);
    nova.addEventListener('pointerup', soltarBarraCuringa);
    nova.addEventListener('pointercancel', soltarBarraCuringa);
  }
  function moverBarraCuringa(ev) {
    if (!arrastoBarra || ev.pointerId !== arrastoBarra.id ||
        !ui.curingaPopup) return;
    ev.preventDefault();
    ui.curingaPopup.rascunho[ui.curingaPopup.atualUid] =
      valorBarraCuringa(ev, arrastoBarra.el);
    desenharCuringaPopup();
    reatarBarraCuringa(ev);
  }
  function soltarBarraCuringa(ev) {
    if (!arrastoBarra || ev.pointerId !== arrastoBarra.id) return;
    arrastoBarra = null;
    ui.suppressClickUntil = Date.now() + 400;
  }
  function iniciarBarraCuringa(ev, barra) {
    if (!ui.curingaPopup || arrastoBarra) return;
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    arrastoBarra = { id: ev.pointerId, el: barra };
    ui.curingaPopup.rascunho[ui.curingaPopup.atualUid] =
      valorBarraCuringa(ev, barra);
    desenharCuringaPopup();
    reatarBarraCuringa(ev);
  }
  /* teclado: barrinha com ←/→ (e ↑/↓); curinga escolhido com
     Enter/Espaço abre o pop-up */
  document.addEventListener('keydown', function (ev) {
    if (!ev.target.closest) return;
    var barra = ev.target.closest('.curinga-barra');
    if (barra && ui.curingaPopup) {
      var pop = ui.curingaPopup;
      var atual = pop.rascunho[pop.atualUid];
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp' ||
          ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        var d = (ev.key === 'ArrowRight' || ev.key === 'ArrowUp')
          ? 1 : -1;
        pop.rascunho[pop.atualUid] = atual == null
          ? (d > 0 ? 1 : 16)
          : Math.max(1, Math.min(16, atual + d));
        desenharCuringaPopup();
        var nova = $modal.querySelector('.curinga-barra');
        if (nova) nova.focus();
      }
      return;
    }
    var escEl = ev.target.closest(
      '.escolhidas .carta.curinga-escolhida');
    if (escEl && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault();
      abrirCuringaPopup(escEl.getAttribute('data-uid'));
    }
  });
  document.addEventListener('pointerdown', function (ev) {
    if (!ev.target.closest) return;
    var barra = ev.target.closest('.curinga-barra');
    if (barra) { iniciarBarraCuringa(ev, barra); return; }
    var evEl = ev.target.closest('.carta.em-evidencia');
    if (evEl) { iniciarArrastoEvidencia(ev, evEl); return; }
    var escEl = ev.target.closest('.escolhidas .carta.escolhida');
    if (escEl) { iniciarArrastoEscolhida(ev, escEl); return; }
    var maoEl = ev.target.closest('.mao-leque .carta.na-mao');
    if (maoEl) iniciarArrastoLeque(ev, maoEl);
  });

  /* ---------- eventos (delegação por data-action) ---------- */
  document.addEventListener('click', function (ev) {
    if (Date.now() < ui.suppressClickUntil) return;
    var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');
    if (el.hasAttribute('data-exige-nome') && !nomePreenchido()) {
      avisarFaltaNome();
      return;
    }
    switch (action) {
      case 'criar-sala': criarSala(); break;
      case 'continuar-salva': continuarSalva(); break;
      case 'alternar-tema': {
        ui.tema = ui.tema === 'claro' ? 'escuro' : 'claro';
        try { localStorage.setItem('pipoca-tema', ui.tema); }
        catch (e) { /* ok */ }
        aplicarTema();
        render(); /* nomes mudam de variante de cor */
        break;
      }
      case 'alternar-escalada': {
        ui.escaladaCriar = !ui.escaladaCriar;
        try {
          localStorage.setItem('pipoca-escalada',
            ui.escaladaCriar ? '1' : '0');
        } catch (e) { /* ok */ }
        el.classList.toggle('ligada', ui.escaladaCriar);
        el.setAttribute('aria-checked', String(ui.escaladaCriar));
        break;
      }
      case 'entrar-sala':
        ui.inicioAberto = ui.inicioAberto === 'entrar' ? null : 'entrar';
        closeModal();
        renderHome();
        break;
      case 'entrar-com-codigo':
        enterByCode(ui.codigoDigitado);
        break;
      case 'ler-qr':
        openScanner(function (texto) {
          acceptInvite(texto);
        }, function () { closeModal(); render(); });
        break;
      case 'scanner-cancelar': break; // tratado no próprio scanner
      case 'entrar-convite':
        if (ui.pendingInvite) acceptInvite(ui.pendingInvite);
        break;
      case 'cancelar-convite':
        ui.pendingInvite = null;
        limparHashConvite();
        renderHome();
        break;
      case 'cancelar-busca-codigo':
        if (ui.buscaCodigo) ui.buscaCodigo.cancelada = true;
        cancelCodeLookup();
        closeModal();
        break;
      case 'cancelar-entrada':
        closeModal();
        ui.inicioAberto = 'entrar';
        renderHome();
        break;
      case 'cancelar-entrada-servidor':
        voltarAoInicio();
        break;
      case 'escolher-sala-codigo': {
        var cand = ui.codigoCandidatos;
        var sala = cand && cand.salas[Number(el.getAttribute('data-id'))];
        if (sala) acceptInvite(sala.invite, cand.code);
        break;
      }
      case 'voltar-inicio': voltarAoInicio(); break;
      case 'regras': abrirRegras(); break;
      case 'fechar-modal': closeModal(); break;
      case 'escolher-cor': openColorPicker(); break;
      case 'cor-inicial': {
        ui.corInicial = el.getAttribute('data-cor');
        ui.corInicialManual = true;
        try { localStorage.setItem('pipoca-cor', ui.corInicial); }
        catch (e) { /* ok */ }
        closeModal();
        render();
        break;
      }
      case 'trocar-cor':
        if (doAction({ type: 'setColor',
            color: el.getAttribute('data-cor') })) {
          try {
            localStorage.setItem('pipoca-cor',
              el.getAttribute('data-cor'));
          } catch (e) { /* ok */ }
          closeModal();
        }
        break;
      case 'alternar-qr':
        ui.qrAberto = !ui.qrAberto;
        refreshInvite();
        break;
      case 'atualizar-codigo': gerarNovoCodigo(); break;
      case 'mostrar-convite': openInviteModal(); break;
      case 'comecar':
        if (ui.view && ui.view.canStart) doAction({ type: 'start' });
        break;
      case 'sair': confirmarSair(); break;
      case 'confirmar-sair': sairDaSala(); break;
      case 'menu-jogo': abrirMenuJogo(); break;
      case 'mostrar-placar': abrirPlacar(); break;
      case 'abrir-fora':
        if (minhaVez(ui.view) &&
            apresentandoInsuperavel(ui.view)) {
          toast('Formação insuperável — veja a jogada.');
          break;
        }
        /* na sua vez, com carta elegível, tocar na Panela já é o
           caminho de escolher a que volta ao passar */
        abrirFora(minhaVez(ui.view) && ui.view.passOptions &&
          ui.view.passOptions.tipo === 'volta' ? 'passar' : 'ver');
        break;
      case 'carta-fora':
        ev.stopPropagation();
        tocarFora(el.getAttribute('data-uid'));
        break;
      case 'fechar-fora': fecharFora(); break;
      case 'fechar-evidencia':
        if (!ui.animando) fecharEvidencia(false);
        break;
      case 'declarar': {
        if (ativaInsuperavel(ui.view)) break;
        /* liga/desliga: tocar no mesmo valor desclica e fica sem
           nenhum, pra pensar de novo; tocar no outro troca */
        var uidD = el.getAttribute('data-uid');
        var valorD = Number(el.getAttribute('data-valor'));
        ui.selecionadas.forEach(function (s) {
          if (s.uid === uidD) {
            s.declared = s.declared === valorD ? null : valorD;
          }
        });
        render();
        break;
      }
      case 'curinga-aba':
        if (ui.curingaPopup) {
          ui.curingaPopup.atualUid = el.getAttribute('data-uid');
          desenharCuringaPopup();
        }
        break;
      case 'curinga-limpar':
        if (ui.curingaPopup) {
          /* desclica só o curinga aberto */
          ui.curingaPopup.rascunho[ui.curingaPopup.atualUid] = null;
          desenharCuringaPopup();
        }
        break;
      case 'curinga-fechar':
        closeModal(); /* sem declarar: rascunho descartado */
        break;
      case 'curinga-ok': {
        if (ui.curingaPopup) {
          var rascunhoOk = ui.curingaPopup.rascunho;
          ui.selecionadas.forEach(function (sel) {
            if (sel.uid in rascunhoOk) {
              sel.declared = rascunhoOk[sel.uid];
            }
          });
        }
        closeModal();
        render(); /* Jogar acende se supera */
        break;
      }
      case 'jogar': {
        if (!podeJogar(ui.view)) break;
        var cartas = ui.selecionadas.map(function (s) {
          return { uid: s.uid, declared: s.declared };
        });
        ui.selecionadas = [];
        ui.evidenciaUid = null;
        limparVoltou();
        doAction({ type: 'play', cards: cartas });
        break;
      }
      case 'passar': abrirPassar(); break;
      case 'passar-estoura':
        closeModal();
        ui.selecionadas = [];
        limparVoltou();
        doAction({ type: 'pass',
          estouraUid: el.getAttribute('data-uid') });
        break;
      case 'passar-confirmar':
        closeModal();
        ui.selecionadas = [];
        limparVoltou();
        doAction({ type: 'pass' });
        break;
      case 'proxima-rodada': doAction({ type: 'nextRound' }); break;
      case 'nova-partida': doAction({ type: 'newMatch' }); break;
      default: break;
    }
  });
  var statusBolinha = document.getElementById('status-bolinha');
  if (statusBolinha) {
    statusBolinha.addEventListener('click', function () {
      var st = statusConexaoAtual();
      if (st) toast(st.texto, 2000);
    });
  }

  /* convite vindo no QR Code (#entrar=...): guarda para a entrada */
  try {
    var hashMatch = String(location.hash || '')
      .match(/entrar=([0-9]+\.[A-Za-z0-9_-]+)/);
    if (hashMatch) {
      decodeInvite(hashMatch[1]); // valida; se for lixo, ignora
      ui.pendingInvite = hashMatch[1];
    }
  } catch (e) { ui.pendingInvite = null; }

  aplicarTema();
  renderHome();
  verificarAtualizacao(true);
})(typeof window !== 'undefined' ? window : globalThis);
