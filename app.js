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
 * (manual pág. 09/18). A resposta precisa ser MAIS FORTE na
 * hierarquia e respeitar a ordem da quantidade: mesma
 * quantidade ou uma carta a mais (não pula de 1 para 3) —
 * exceção de potência: categoria maior com MENOS cartas pode
 * (par, 2 cartas iguais, supera sequência de três, 3
 * diferentes). Sem Escalada, a abertura pode ter qualquer
 * tamanho e a resposta também é qualquer formação mais forte. A trinca de 16 é insuperável
 * (nem outra trinca de 16 empata: a resposta precisa superar) —
 * o dono ganha a disputa e o próximo só pode passar. Formação
 * superada: o dono recolhe
 * e ESTOURA cada carta (sobe de nível; quem já está no Nível 4
 * continua curinga e volta pra dentro da Panela, reutilizável).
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
   * Cada Pipoca tem 4 níveis, dois por face (metade ativa em cima),
   * clareando na evolução: N1 amarelo escuro/laranja (frente
   * girada 180° na imagem), N2 amarelo claro (frente 0°), N3
   * amarelo pálido (verso 0°, declara um dos dois valores) e N4
   * branco (verso 180°, curinga "?", declara qualquer 1–16).
   * DECK_TABLE[idx] = [n1, n2, [n3a, n3b]] — conferida nas imagens
   * e no exemplo do manual (Pipoca 10 no N1 vira 5 no N2, depois
   * 7/12 no N3); N1, N2 e os dois valores do N3 são permutações
   * de 1–16.
   * As imagens vêm de cards-data.js (global PIPOCA_CARTAS); o motor
   * não depende delas, só desta tabela. */
  var DECK_TABLE = [
    [14, 1, [3, 16]], [16, 2, [1, 15]], [13, 3, [4, 14]], [15, 4, [2, 13]],
    [10, 5, [7, 12]], [12, 6, [5, 11]], [9, 7, [8, 10]], [11, 8, [6, 9]],
    [6, 9, [11, 8]], [8, 10, [9, 7]], [5, 11, [12, 6]], [7, 12, [10, 5]],
    [2, 13, [15, 4]], [4, 14, [13, 3]], [1, 15, [16, 2]], [3, 16, [14, 1]]
  ];
  /* Nível sempre inteiro 1–4 (v65): snapshot/partida salva com
     nível fora do formato (ex.: texto) não pode fazer a carta
     ser lida/mostrada como outro nível — N2 vencida volta N3,
     nunca N1. Estouro: N1→N2, N2→N3, N3→N4, N4→N4. */
  function nivelCarta(card) {
    var n = Math.floor(Number(card && card.nivel));
    return n >= 1 && n <= 4 ? n : 1;
  }
  function nivelAposEstouro(nivel) {
    var n = Math.floor(Number(nivel));
    if (!(n >= 1)) return 2;
    return n >= 4 ? 4 : n + 1;
  }
  function cardValues(idx) {
    var t = DECK_TABLE[idx];
    return t ? { n1: t[0], n2: t[1], n3: [t[2][0], t[2][1]] } : null;
  }
  /* Valores que uma carta pode declarar no nível em que está.
     N1/N2: o impresso em pé. N3: um dos dois impressos. N4: 1–16. */
  function declaredOptions(card) {
    var v = cardValues(card.idx);
    if (!v) return [];
    var nivel = nivelCarta(card);
    if (nivel === 1) return [v.n1];
    if (nivel === 2) return [v.n2];
    if (nivel === 3) return [v.n3[0], v.n3[1]];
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
     par de 5. Com formação ativa e Escalada, a resposta
     precisa ser mais forte na hierarquia (única < seq2 < seq3 <
     par < trinca) E respeitar a ordem da quantidade: mesma
     quantidade ou uma carta a mais — de uma carta não se pula
     direto pra três. Exceção de potência: categoria maior com
     MENOS cartas pode (par supera sequência de três mesmo com
     menos cartas). Sem Escalada, qualquer formação mais forte
     responde, de qualquer quantidade. */
  function superaFormacao(nova, ativa, escalada, esvaziaPanela) {
    if (!nova) return false;
    if (!ativa) {
      return !escalada || nova.qtd === 1 || !!esvaziaPanela;
    }
    if (compareFormation(nova, ativa) <= 0) return false;
    if (!escalada) return true;
    return nova.qtd === ativa.qtd || nova.qtd === ativa.qtd + 1 ||
      (nova.cat > ativa.cat && nova.qtd < ativa.qtd);
  }
  /* A formação ativa é insuperável? Manual (págs. 4–6): a resposta
     precisa ser MAIS FORTE (empate não supera), valores vão de 1 a
     16 e a trinca é a categoria mais forte — logo a trinca de 16
     não tem resposta, nem outra trinca de 16. Basta testar a
     resposta mais forte de cada quantidade (1 carta: única de 16;
     2: par de 16; 3: trinca de 16); se nenhuma supera, nenhuma
     formação supera — mesmo com a ordem da quantidade da
     Escalada (mesma/+1, ou categoria maior com menos cartas).
     É a única insuperável: carta única de 16 recebe sequência
     de duas/par, sequência de três 14–15–16 recebe par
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
   * As mesmas 8 cores do Sea Salt & Paper (v55): preto, vermelho,
   * azul único, amarelo, verde, roxo, laranja e rosa — sem tons
   * quase equivalentes. Até 8 pessoas nunca duas com a mesma cor;
   * escolher a cor de outra pessoa troca as cores entre os dois.
   * Sala maior que 8 (vai até 20) repete cor, sempre a menos usada
   * primeiro. O nome aparece na cor escolhida (variante clareada
   * `texto`, legível no fundo escuro); a bolinha usa a cor pura
   * (`hex`). */
  var PLAYER_COLORS = [
    { id: 'preto', name: 'Preto', hex: '#141414' },
    { id: 'vermelho', name: 'Vermelho', hex: '#e5392e' },
    { id: 'azul', name: 'Azul', hex: '#1e88e5' },
    { id: 'amarelo', name: 'Amarelo', hex: '#f5c400' },
    { id: 'verde', name: 'Verde', hex: '#1faa59' },
    { id: 'roxo', name: 'Roxo', hex: '#8e44ec' },
    { id: 'laranja', name: 'Laranja', hex: '#f07d12' },
    { id: 'rosa', name: 'Rosa', hex: '#ec2f8f' }
  ];
  /* Migração da paleta antiga de 20 cores (até a v54): cada cor
     removida cai na mais parecida das 8, se estiver livre; senão a
     pessoa recebe outra livre (sem colisão até 8 pessoas). Vale pra
     partida salva/snapshot, cor guardada no aparelho e aparelho
     ainda numa versão antiga entrando/trocando de cor. */
  var CORES_REMOVIDAS = {
    'turquesa': 'verde', 'marrom': 'laranja', 'cinza': 'preto',
    'lima': 'verde', 'magenta': 'rosa', 'azul-marinho': 'azul',
    'coral': 'vermelho', 'verde-escuro': 'verde', 'vinho': 'vermelho',
    'dourado': 'amarelo', 'lilas': 'roxo', 'ciano': 'azul'
  };
  function corMigrada(id) {
    if (PLAYER_COLORS.some(function (c) { return c.id === id; })) {
      return id;
    }
    return CORES_REMOVIDAS[id] || null;
  }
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
     escurecida no fundo claro (amarelo some no creme) */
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
    /* cor removida na v55 cai na equivalente; desconhecida: azul */
    return playerColorInfo(CORES_REMOVIDAS[id] || 'azul', claro);
  }
  function corValida(id) {
    return PLAYER_COLORS.some(function (c) { return c.id === id; });
  }
  /* Primeira cor livre para quem não tem padrão nem escolha: azul
     primeiro, depois a ordem da paleta. Com as 8 já usadas (sala
     com mais de 8), a menos usada — repetir o mínimo possível,
     nunca empilhar todo mundo no azul. `counts` = usos por cor. */
  function primeiraCorLivre(counts) {
    var ordem = ['azul'].concat(PLAYER_COLORS.map(function (c) {
      return c.id;
    }).filter(function (id) { return id !== 'azul'; }));
    var melhor = ordem[0];
    for (var i = 0; i < ordem.length; i++) {
      if (!counts[ordem[i]]) return ordem[i];
      if (counts[ordem[i]] < counts[melhor]) melhor = ordem[i];
    }
    return melhor;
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
  /* Mapa id -> cor das 8 para todos, sem mexer no estado. Quem já
     tem cor válida e ainda não repetida mantém; cor removida na
     v55 tenta a equivalente; duplicada/removida sem equivalente
     livre cai no padrão do nome ou na primeira livre — sem
     colisão até 8 pessoas, repetindo a menos usada acima disso.
     Determinístico pela ordem dos jogadores: igual em todos os
     aparelhos ao migrar partida salva/snapshot antigo. */
  function assignedPlayerColors(state) {
    var counts = {}, result = {};
    state.players.forEach(function (p) {
      if (corValida(p.color) && !counts[p.color]) {
        result[p.id] = p.color; counts[p.color] = 1;
      }
    });
    state.players.forEach(function (p) {
      if (result[p.id]) return;
      var migrada = corMigrada(p.color);
      var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(p.name)];
      var color = (migrada && !counts[migrada]) ? migrada
        : (padrao && !counts[padrao]) ? padrao
        : primeiraCorLivre(counts);
      result[p.id] = color;
      counts[color] = (counts[color] || 0) + 1;
    });
    return result;
  }
  function ensurePlayerColors(state) {
    var map = assignedPlayerColors(state);
    state.players.forEach(function (p) { p.color = map[p.id]; });
    return state;
  }
  /* Cor de quem está entrando: a escolhida (migrada, se for da
     paleta antiga) vale se estiver livre; senão o padrão do nome
     (se livre) ou a primeira livre — nunca rouba de quem já está
     na sala. Com as 8 usadas, a menos usada. */
  function pickPlayerColor(state, name, wanted) {
    var counts = {};
    var map = assignedPlayerColors(state);
    Object.keys(map).forEach(function (id) {
      counts[map[id]] = (counts[map[id]] || 0) + 1;
    });
    var querida = corMigrada(wanted);
    if (querida && !counts[querida]) return querida;
    var padrao = DEFAULT_PLAYER_COLORS[normalizePlayerName(name)];
    if (padrao && !counts[padrao]) return padrao;
    return primeiraCorLivre(counts);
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
   * Cada jogador guarda dentro/fora; `saiu` é só legado de
   * partidas salvas até a v62 (curinga vencido que sumia) — o
   * sanitizeState devolve essas cartas pra dentro e limpa a lista.
   * A formação ativa guarda as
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
      roundHistory: [], // [{round, winnerId}] p/ o Placar (v54)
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
  /* Estoura uma carta e ela volta pra dentro da Panela do dono:
     sobe um nível; quem já está no Nível 4 continua curinga
     (pipoca estourada reutilizável, não sai de vez — v63).
     Devolve o registro do estouro p/ animação. */
  function estourarCarta(dono, card) {
    var de = nivelCarta(card);
    card.nivel = nivelAposEstouro(de);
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
      return nivelCarta(c) < 4;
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
        var corNova = corMigrada(action.color);
        if (!corNova) return err('Cor inválida.');
        if (me.color === corNova) return OK;
        var donoCor = state.players.filter(function (p) {
          return p.color === corNova;
        })[0];
        if (donoCor) donoCor.color = me.color; // troca entre os dois
        me.color = corNova;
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
          carta.nivel = nivelCarta(carta);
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
            : state.escalada &&
                compareFormation(formacao, state.active) > 0
              ? 'Com Escalada, a resposta mantém a quantidade ' +
                'ou usa uma carta a mais — não pula de uma ' +
                'pra três (categoria mais forte com menos ' +
                'cartas pode).'
              : 'A formação precisa superar a que está na mesa.');
        }
        /* formação anterior superada: o dono recolhe e estoura cada
           carta pra dentro da Panela (N4 continua curinga) */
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
          if (!Array.isArray(state.roundHistory)) {
            state.roundHistory = [];
          }
          state.roundHistory.push({ round: state.round,
            winnerId: atual.id });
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
            nivel: nivelCarta(voltando) });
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
        state.roundHistory = [];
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
            nivel: nivelCarta(c), declared: state.active.declared[i] };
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
      roundHistory: Array.isArray(state.roundHistory)
        ? cloneJson(state.roundHistory) : [],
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
  /* Sala de teste secreta (v83): digitar XXX em "Entrar numa sala"
     abre a configuração de teste local (quantidade par + nomes
     editáveis) e a mesa roda neste aparelho, alternando a tela
     entre os jogadores pelo botãozinho de cores no topo. XXX
     nunca é código de sala de verdade: normalizeRoomCode o
     recusa e randomRoomCode nunca o sorteia. Não aparece no
     Como jogar nem em botão nenhum da inicial/mesa real. */
  var CODIGO_TESTE = 'XXX';
  function ehCodigoTeste(text) {
    return String(text || '').trim().toUpperCase() === CODIGO_TESTE;
  }
  function normalizeRoomCode(text) {
    var clean = String(text || '').toUpperCase().replace(/[^A-Z]/g, '');
    if (clean.length !== 3 || clean === CODIGO_TESTE) return null;
    for (var i = 0; i < clean.length; i++) {
      if (ROOM_CODE_CHARS.indexOf(clean[i]) === -1) return null;
    }
    return clean;
  }
  function randomRoomCode() {
    var code = CODIGO_TESTE;
    while (code === CODIGO_TESTE) {
      var bytes = randomBytes(3);
      code = '';
      for (var i = 0; i < 3; i++) {
        code += ROOM_CODE_CHARS[bytes[i] % ROOM_CODE_CHARS.length];
      }
    }
    return code;
  }
  /* Estado da sala de teste (v83): mesmos motor/regras da sala
     real — createGame + addPlayer, na sala de espera, pronto
     para o 'start' (sorteio, decks por par, Escalada como
     configurada). Quantidade par 2–20 (a tela oferece 2/4/6);
     nome vazio vira "Jogador N"; cores distintas pela mesma
     escolha da entrada real. Devolve null se a quantidade não
     for par válida. Nada aqui toca rede nem armazenamento. */
  function criarEstadoTeste(nomes, escalada, corPrimeiro, seed) {
    if (!Array.isArray(nomes) || nomes.length < 2 ||
        nomes.length > MAX_JOGADORES || nomes.length % 2 !== 0) {
      return null;
    }
    var limpos = nomes.map(function (nome, i) {
      return String(nome || '').trim().slice(0, 30) ||
        'Jogador ' + (i + 1);
    });
    var state = createGame(limpos[0], seed, 'teste-1', corPrimeiro,
      !!escalada);
    for (var i = 1; i < limpos.length; i++) {
      var r = applyAction(state, 'teste-' + (i + 1),
        { type: 'addPlayer',
          player: { id: 'teste-' + (i + 1), name: limpos[i] } });
      if (!r.ok) return null;
    }
    return state;
  }
  /* Troca de tela por toque (v94): cada toque na bolinha de
     cores avança direto pro próximo jogador, em ciclo na
     ordem da configuração — com 2 alterna, com 4/6 avança um
     por toque e volta ao início. Sem popup de escolha: quem
     chama dispara o mesmo trocarTelaTeste (seleção guardada
     + replay) que a escolha no popup disparava. */
  function proximaTelaTeste(jogadores, atualId) {
    if (!Array.isArray(jogadores) || jogadores.length < 2) {
      return null;
    }
    for (var i = 0; i < jogadores.length; i++) {
      if (jogadores[i] && jogadores[i].id === atualId) {
        var proximo = jogadores[(i + 1) % jogadores.length];
        return proximo ? proximo.id : null;
      }
    }
    return null;
  }
  /* Replay da sala de teste (v85): enquanto uma tela não está
     sendo vista, as ações públicas dos outros (jogar, passar,
     sorteio, nova rodada) ficam guardadas com uma foto do
     estado logo depois de cada uma. Ao trocar pra aquela tela,
     a interface reproduz a fila na ordem, na perspectiva de
     quem entra, antes de liberar vez/interação — em vez de já
     cair na vez dele sem ter visto o que os outros fizeram.
     Só no teste local: nada disto entra no estado replicado,
     na rede ou na partida salva. Reordenar a própria mão e
     trocar de cor não têm animação pros outros (a cor nova já
     aparece na foto seguinte/final), então não entram na fila;
     detalhe privado do passe (qual carta voltou/estourou) só
     o dono vê, como na sala de verdade (viewFor filtra). */
  function eventoReplayTeste(evento) {
    return !!evento && ['play', 'pass', 'sorteio', 'novaRodada']
      .indexOf(evento.kind) !== -1;
  }
  function registrarHistoricoTeste(historico, state, actorId,
      estadoAntes) {
    if (!Array.isArray(historico) || !state ||
        !eventoReplayTeste(state.lastEvent)) {
      return historico;
    }
    var jaTem = historico.some(function (item) {
      return item && item.seq === state.seq;
    });
    if (jaTem) return historico;
    historico.push({ seq: state.seq,
      actorId: actorId ||
        (state.lastEvent && state.lastEvent.actorId) || null,
      evento: cloneJson(state.lastEvent),
      /* v99: foto de ANTES da ação — o passo do replay
         desenha ela primeiro (sem pintar) pra capturar a
         mesa como quem revê a deixou: na abertura, nenhuma
         carta; superando, as que estavam na mesa. Sem ela,
         o primeiro passo capturava a tela final de quem
         jogou e a carta já estava lá antes de surgir,
         duplicada com a que entra pela esquerda */
      estadoAntes: estadoAntes ? cloneJson(estadoAntes) : null,
      estado: cloneJson(state) });
    return historico;
  }
  /* O que aquela tela ainda não viu: ações depois do último seq
     visto por ela, sem as dela mesma (quem agiu estava com a
     tela aberta e já viu ao vivo), na ordem em que aconteceram. */
  function replayPendenteTeste(historico, vistoSeq, jogadorId) {
    var visto = typeof vistoSeq === 'number' ? vistoSeq : -1;
    return (Array.isArray(historico) ? historico : [])
      .filter(function (item) {
        return item && item.seq > visto &&
          eventoReplayTeste(item.evento) &&
          item.actorId !== jogadorId;
      })
      .sort(function (a, b) { return a.seq - b.seq; });
  }
  /* Foto que todas as telas já viram pode sair da memória; a de
     quem ainda não viu fica, mesmo que demore a trocar. */
  function podarHistoricoTeste(historico, visto, ids) {
    if (!Array.isArray(historico) || !Array.isArray(ids) ||
        !ids.length) {
      return historico;
    }
    var menor = Math.min.apply(null, ids.map(function (id) {
      return visto && typeof visto[id] === 'number' ? visto[id] : -1;
    }));
    return historico.filter(function (item) {
      return item && item.seq > menor;
    });
  }
  /* Efeitos daquela ação NA TELA de quem está revendo, os mesmos
     da sala real: estouro só pra quem foi superado, voo pra fora
     só pro dono da formação que ficou, vencedor pra todos. */
  function efeitosReplayTeste(item, jogadorId) {
    var ev = (item && item.evento) || {};
    var estado = (item && item.estado) || {};
    return {
      estouro: ev.kind === 'play' && ev.superouId === jogadorId &&
          ev.estouradas && ev.estouradas.length
        ? ev.estouradas : null,
      vooFora: ev.kind === 'pass' && ev.donoId === jogadorId,
      vencedor: ev.kind === 'play' && !!ev.vitoria &&
        estado.phase === 'matchEnd' &&
        estado.matchWinnerId === ev.actorId,
      insuperavel: ev.kind === 'play' && !!ev.insuperavel &&
        !ev.vitoria
    };
  }
  /* Tempo de cada passo do replay: o bastante pra observar a
     formação/aviso e a animação que a ação tem na sala real
     (estouro ~1,9s, voo ~1,55s, apresentação da trinca de 16
     os mesmos 3s). Vencedor devolve null: espera o toque que
     fecha a animação, como na sala real. Movimento reduzido
     encurta os passos sem animação, mas mantém a leitura. */
  function duracaoReplayTeste(item, jogadorId, movimentoReduzido) {
    var ev = (item && item.evento) || {};
    var efeitos = efeitosReplayTeste(item, jogadorId);
    if (efeitos.vencedor) return null;
    /* v92/v100: a formação do adversário entra pela
       esquerda, pousa sobre a anterior um tempo mínimo e
       só então as superadas descem ao meio e evoluem — o
       passo espera entrada+descida+evolução */
    if (efeitos.insuperavel) {
      return efeitos.estouro ? 4500 : (ev.superouId ? 4500 : 3000);
    }
    if (movimentoReduzido) return 900;
    /* v100: entrada + vencidas descendo ao meio + evolução */
    if (efeitos.estouro) return 4500;
    if (efeitos.vooFora) return 1750;
    if (ev.kind === 'play' && ev.vitoria) return 2200;
    if (ev.kind === 'sorteio' || ev.kind === 'novaRodada') {
      return 1900; /* v102: espera as 8 cartas desdobrarem */
    }
    if (ev.kind === 'play' && ev.actorId !== jogadorId) {
      /* v92/v100: entrada pela esquerda; superando, as
         vencidas descem ao meio e evoluem antes de a nova
         subir ao centro */
      return ev.superouId ? 4500 : 1750;
    }
    if (ev.kind === 'play' && ev.actorId === jogadorId &&
        ev.superouId) {
      /* v96: no replay não há frente desenhada, a sua
         formação entra pela esquerda como na tela do
         adversário — mesmo tempo do passo de terceiro */
      return 4500;
    }
    return 1500;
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
  var VERSAO_ATUAL = 116;
  var PROTO = 1;
  /* Botões desenhados aprovados na preview-passar-vez (v45;
     v47: JOGAR um pouco maior, 88px). */
  var BOTAO_PASSAR_VEZ_IMG = 'data:image/webp;base64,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';
  var BOTAO_JOGAR_IMG = 'data:image/webp;base64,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';
  /* Pipoca exatamente a da foto/logo (v56, prévia
     preview-inicial-escalada aprovada): recorte transparente
     208x189, sem ícone — a própria pipoca é o compartimento
     da Escalada dentro do botão Criar e as pipocas soltas. */
  var PIPOCA_ESCALADA_IMG = 'data:image/webp;base64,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';
  /* Celular x tablet pela tela física (menor lado, em px CSS):
     iPhone/Android de bolso fica abaixo de 600; iPad/tablet fica
     em 600 ou mais (iPad mini: 744). Tablet pequeno identificado
     pelo navegador também conta como tablet; dobrável aberto,
     com menor lado de tablet, pode deitar. Sem toque e tela
     grande (computador) nunca é celular. */
  function aparelhoCelular(menorLadoTela, temToque, agente) {
    var menor = Number(menorLadoTela) || 0;
    if (menor >= 600) return false;
    var ua = String(agente || '');
    if (/iPad|Tablet/i.test(ua)) return false;
    if (/Android/i.test(ua) && !/Mobile/i.test(ua)) return false;
    if (/iPhone|iPod/i.test(ua)) return true;
    return !!temToque && menor > 0;
  }
  /* v75: celular deitado pela orientação REAL do aparelho,
     não pela proporção da área visível. No Android, abrir o
     teclado encolhe a altura visível para menos que a largura
     e a conta largura>altura fingia paisagem, mostrando
     "Vire o celular de volta" ao digitar nome/código.
     screen.orientation.type não muda com o teclado: manda
     nele quando existe; sem ele, campo focado (teclado aberto)
     nunca conta como deitado. */
  function celularDeitado(largura, altura, tipoOrientacao, digitando) {
    var tipo = String(tipoOrientacao || '');
    if (tipo.indexOf('landscape') === 0) return true;
    if (tipo.indexOf('portrait') === 0) return false;
    if (digitando) return false;
    return Number(largura) > Number(altura);
  }
  /* Proporcionalidade iPad/tablet (v72, igual ao Nanatoridori
     v19): uma escala só — celular é a base (escala 1, nada
     muda no iPhone); iPad/tablet crescem na mesma proporção em
     mão, centro, escolhidas, Panela, botões, cabeçalho, modal
     e tela inicial, limitados pela altura pra pilha da mesa
     caber deitado. iPad em pé ~1,64; deitado ~1,14. */
  function escalaTela(largura, altura) {
    largura = largura || 393; altura = altura || 852;
    var mesa = Math.min(largura, largura >= 700 ? 680 : 520) - 28;
    return Math.max(1, Math.min(mesa / 365, altura / 720, 1.65));
  }
  /* Geometria pura do leque da mão/fora (v77, prévia
     preview-mao-angulo aprovada): pontas a 3° permitem cartas
     +11% (120x167 a 393px) com o mesmo passo de 30,7px.
     A mesa útil é .app (96vw, teto 480*esc, padding de 12px
     de cada lado) com overflow hidden. Se o leque desejado
     não couber nessa mesa, primeiro as cartas ficam menos
     inclinadas (máx. 3° nas pontas) e o arco achata pra
     altura total não invadir as escolhidas; só então o passo
     fecha o mínimo necessário. Nunca reduz a carta. */
  function geometriaLequeMedida(n, larguraTela, alturaTela) {
    n = Math.max(1, Math.floor(Number(n) || 1));
    larguraTela = Number(larguraTela) || 393;
    alturaTela = Number(alturaTela) || 852;
    var meio = (n - 1) / 2;
    var meioAbs = Math.abs(meio);
    var esc = escalaTela(larguraTela, alturaTela);
    var largura = Math.min(larguraTela, 480 * esc) - 24 * esc;
    /* v77: mão +11% da prévia aprovada (120x167 a 393px);
       cartaWBase segue a base antiga só pro passo desejado do leque,
       pra não esconder mais os números */
    var cartaW = Math.min(larguraTela * 0.3046, 131.2 * esc,
      alturaTela * 0.1992);
    var cartaH = cartaW * 2079 / 1488;
    var cartaWBase = Math.min(larguraTela * 0.26, 112 * esc,
      alturaTela * 0.17);
    var passoAngDesejado = n > 1 ? Math.min(5.5, 22 / (n - 1)) : 0;
    var angMax = meioAbs * passoAngDesejado;
    var giro = 0.62 * cartaWBase * 2079 / 1488 *
      Math.sin(angMax * Math.PI / 180);
    var passo = 0;
    if (n > 1) {
      var cabe = (largura / 2 - 4 - cartaWBase / 2 - giro) / meioAbs;
      passo = Math.max(18 * esc, Math.min(46 * esc, cabe));
    }
    /* alcance horizontal real do canto superior da carta da
       ponta: transform-origin 50% 62% no CSS */
    function alcance(angGraus) {
      var rad = angGraus * Math.PI / 180;
      return cartaW / 2 * Math.cos(rad) +
        0.62 * cartaH * Math.sin(rad);
    }
    var larguraMesa = Math.min(larguraTela * 0.96, 480 * esc) - 24;
    var limite = larguraMesa / 2 - 4 * esc;
    var arco = 2.2;
    if (n > 1 && meioAbs * passo + alcance(angMax) > limite) {
      angMax = Math.min(angMax, 3);
      arco = 0.9;
      passo = Math.min(passo,
        Math.max(0, (limite - alcance(angMax)) / meioAbs));
    }
    return { meio: meio, passo: passo, arco: arco,
      passoAng: n > 1 ? angMax / meioAbs : 0,
      cartaW: cartaW, cartaH: cartaH, escala: esc };
  }
  /* v80 (prévia preview-reposicionar-solta aprovada): ordem do
     leque ao arrastar de lado uma carta selecionada — o grupo
     selecionado (1 a 3, na ordem da mão) anda junto e fica junto,
     as outras abrem espaço; dx em px, passo = passo do leque.
     Pura, pra testar sem DOM. */
  function ordemReposicionarGrupo(leque, grupo, dx, passo) {
    var noGrupo = {};
    (grupo || []).forEach(function (uid) { noGrupo[uid] = true; });
    var grp = (leque || []).filter(function (uid) {
      return noGrupo[uid];
    });
    if (!grp.length || !(passo > 0)) return (leque || []).slice();
    var resto = leque.filter(function (uid) { return !noGrupo[uid]; });
    var primeiro = leque.indexOf(grp[0]);
    var base = leque.slice(0, primeiro).filter(function (uid) {
      return !noGrupo[uid];
    }).length;
    var vaga = Math.max(0, Math.min(resto.length,
      base + Math.round((dx || 0) / passo)));
    return resto.slice(0, vaga).concat(grp).concat(resto.slice(vaga));
  }
  /* v87: grupo voltando da frente entra junto na vaga escolhida
     na mão completa, preservando a ordem relativa do grupo (a
     ordem em que ele estava na frente). dxCentro é a distância
     do dedo ao centro do leque; pura, pra testar sem DOM. */
  function ordemInserirGrupo(mao, grupo, dxCentro, passo) {
    var noGrupo = {};
    (grupo || []).forEach(function (uid) { noGrupo[uid] = true; });
    var grp = (grupo || []).filter(function (uid) {
      return (mao || []).indexOf(uid) !== -1;
    });
    if (!grp.length || !(passo > 0)) return (mao || []).slice();
    var resto = mao.filter(function (uid) { return !noGrupo[uid]; });
    var meio = (mao.length - 1) / 2;
    var vaga = Math.max(0, Math.min(resto.length,
      Math.round(meio + (dxCentro || 0) / passo)));
    return resto.slice(0, vaga).concat(grp).concat(resto.slice(vaga));
  }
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
      /* v63: curinga vencido não sai de vez. Recupera carta de
         partida salva/snapshot até a v62 que ficou em `saiu`:
         volta pra dentro da Panela no Nível 4, sem duplicar. */
      p.saiu.forEach(function (c) {
        var jaTem = p.dentro.concat(p.fora).some(function (x) {
          return x && c && x.uid === c.uid;
        });
        if (c && !jaTem) {
          c.nivel = 4;
          p.dentro.push(c);
        }
      });
      p.saiu = [];
      p.dentro.concat(p.fora).forEach(function (c) {
        if (c) c.nivel = nivelCarta(c);
      });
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
    if (copy.active && Array.isArray(copy.active.cards)) {
      copy.active.cards.forEach(function (c) {
        if (c) c.nivel = nivelCarta(c);
      });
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
    var ultimoAtor = null; // ator da última ação (sobrevive ao snapshot)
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
      /* sala de teste (v83): peer local não emite nada — nem
         ação, presença ou pedido de snapshot saem do aparelho */
      if (opts.local) return;
      msg.proto = PROTO;
      send(to, msg);
    }
    peer.emit = emit;
    peer.seq = function () { return peer.state ? peer.state.seq : -1; };

    peer.setGenesis = function (state) {
      peer.state = sanitizeState(state);
      peer.joined = true;
      lastApplied = null;
      ultimoAtor = null;
      buffer = {};
      syncWanted = false;
      noteRemoteSeq(peer.state.seq);
      onChange(peer.state, { kind: 'genesis' });
    };
    peer.adoptSnapshot = function (state, ator) {
      peer.state = sanitizeState(state);
      lastApplied = null;
      if (ator) ultimoAtor = ator;
      noteRemoteSeq(peer.state.seq);
      onChange(peer.state, { kind: 'snapshot' });
      processBuffer();
      /* snapshot recebido ainda atrás do maior seq anunciado:
         continua pedindo (retry), sem travar no estado velho */
      if (behind()) peer.requestSync();
      else caughtUp();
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
      ultimoAtor = actor;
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
    function guardarNoBuffer(msg) {
      var guardada = buffer[msg.seq];
      /* duas ações com o mesmo seq esperando o buraco fechar:
         fica a do menor ator (mesmo desempate da ação aplicada) */
      if (!guardada || String(msg.actor) < String(guardada.actor)) {
        buffer[msg.seq] = msg;
      }
    }
    function handleAction(msg) {
      if (typeof msg.seq !== 'number' || !msg.action) return;
      noteRemoteSeq(msg.seq);
      if (!peer.state) {
        guardarNoBuffer(msg);
        peer.requestSync();
        return;
      }
      if (msg.seq === peer.state.seq + 1) {
        applyRemote(msg);
        processBuffer();
        return;
      }
      if (msg.seq > peer.state.seq + 1) {
        guardarNoBuffer(msg);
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

    function snapshotVenceEmpate(msg) {
      if (msg.lastActor && ultimoAtor &&
          msg.lastActor !== ultimoAtor) {
        return String(msg.lastActor) < String(ultimoAtor);
      }
      if (msg.lastActor && !ultimoAtor) return true;
      if (!msg.lastActor && ultimoAtor) return false;
      return JSON.stringify(sanitizeState(msg.state)) <
        JSON.stringify(sanitizeState(peer.state));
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
            /* quem pede está na frente de mim (ação dele não chegou
               aqui): o snapshot oficial é o dele — peço eu também,
               em vez de só mandar o meu velho */
            if (typeof msg.haveSeq === 'number' &&
                msg.haveSeq > peer.seq()) {
              noteRemoteSeq(msg.haveSeq);
              peer.requestSync();
            }
            emit(from, Object.assign({ type: 'snapshot',
              playerId: peer.myId, name: peer.name, seq: peer.state.seq,
              lastActor: ultimoAtor,
              state: sanitizeState(peer.state) }, codigoAtual()));
          }
          break;
        case 'snapshot': {
          var seqSnap = msg.state &&
              typeof msg.state.seq === 'number' ? msg.state.seq : msg.seq;
          noteRemoteSeq(seqSnap);
          if (msg.state && (!peer.state || seqSnap > peer.state.seq)) {
            peer.adoptSnapshot(msg.state, msg.lastActor);
          } else if (msg.state && peer.state &&
              seqSnap === peer.state.seq &&
              JSON.stringify(sanitizeState(msg.state)) !==
                JSON.stringify(sanitizeState(peer.state)) &&
              snapshotVenceEmpate(msg)) {
            /* mesmo seq, estados diferentes (ação feita fora do ar
               nos dois lados e a mensagem se perdeu): vence o
               snapshot do menor ator da última ação — mesmo
               desempate das ações; sem ator conhecido dos dois
               lados, o estado serializado menor, igual nos dois
               aparelhos, pra convergirem sem duplicar */
            peer.adoptSnapshot(msg.state, msg.lastActor);
          } else if (peer.state && seqSnap < peer.state.seq) {
            /* snapshot velho: aviso meu seq pra quem mandou pedir
               o oficial em vez de ficar no estado dele */
            peer.announcePresence(from);
            if (behind()) peer.requestSync();
          } else if (behind()) {
            peer.requestSync();
          }
          break;
        }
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
          if (peer.state && peer.joined &&
              msg.playerId !== peer.myId &&
              (!presenceWasKnown ||
               (typeof msg.seq === 'number' && msg.seq < peer.seq()))) {
            /* novo na sala, ou atrás de mim: minha presença leva
               meu seq e ele pede o snapshot oficial */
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
    cardValues: cardValues, nivelCarta: nivelCarta,
    nivelAposEstouro: nivelAposEstouro,
    declaredOptions: declaredOptions,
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
    corMigrada: corMigrada,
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
    ehCodigoTeste: ehCodigoTeste, criarEstadoTeste: criarEstadoTeste,
    proximaTelaTeste: proximaTelaTeste,
    eventoReplayTeste: eventoReplayTeste,
    registrarHistoricoTeste: registrarHistoricoTeste,
    replayPendenteTeste: replayPendenteTeste,
    podarHistoricoTeste: podarHistoricoTeste,
    efeitosReplayTeste: efeitosReplayTeste,
    duracaoReplayTeste: duracaoReplayTeste,
    encryptInviteForCode: encryptInviteForCode,
    decryptInviteWithCode: decryptInviteWithCode,
    encryptEnvelope: encryptEnvelope, decryptEnvelope: decryptEnvelope,
    makeDeduper: makeDeduper, makeSeqGuard: makeSeqGuard,
    VERSAO_ATUAL: VERSAO_ATUAL, PROTO: PROTO,
    aparelhoCelular: aparelhoCelular, celularDeitado: celularDeitado,
    escalaTela: escalaTela, geometriaLequeMedida: geometriaLequeMedida,
    makePeer: makePeer, planJoin: planJoin,
    ordemReposicionarGrupo: ordemReposicionarGrupo,
    ordemInserirGrupo: ordemInserirGrupo,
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
    selecionadas: [],    // [{uid, declared, frente}] selecionadas;
                         // frente=true é a opção lá em cima (v79)
    declararAtualUid: null, // carta declarando agora, uma por vez (v69)
    declararConfirmadas: {}, // uid -> valor já confirmado (selo vale N)
    declararMexeu: false, // mexeu no valor: qualquer toque confirma
    declararTimer: null, // debounce de 1s (v108), sem barra na tela
    declararReabertaSemMudar: false, // reaberta: sem sumir até mudar
    declararRenderPendente: false,
    evidenciaUid: null,  // carta do leque flutuando à frente, se houver
    evidenciaOrigem: null, // retângulo dela no leque (animação de sair)
    foraAberta: false,   // cartas de fora abertas em leque à frente
    foraModo: 'ver',     // 'ver' (tocou na Panela) | 'passar'
    foraAnimou: false,   // abertura animada já rodou nesta abertura
    foraVoltandoUid: null, // carta de fora levantada p/ voltar (v50)
    animando: false,     // carta voando entre leque e área da frente
    voltouUid: null,     // carta que acabou de voltar de fora
    voltouUids: {},      // cartas que voltaram da formação superada
    voltouAte: 0,        // borda laranja escuro só por 30 segundos
    voltouSeq: -1,       // passe que trouxe a carta (não repetir)
    placarVisivel: false,
    vezAtiva: false,      // é a minha vez (fase do pulso do nome na vez)
    vezDesde: 0,          // quando a vez chegou (fase do pulso)
    jogarDesde: 0,        // quando a escolha ficou jogável (piscadas)
    jogarAssinatura: '',  // escolha jogável atual (mudar reinicia)
    insuperavelChave: '', // formação insuperável já apresentada
    insuperavelAte: 0,    // até quando a jogada fica em apresentação
    insuperavelAbriu: '', // chave cuja ação de passar já abriu sozinha
    suppressClickUntil: 0,
    ultimoEventoSeq: -1, // último lastEvent já anunciado nesta tela
    vooForaTimers: [],  // voo da formação pra fora da Panela (v59)
    entradaSeq: -1,     // formação do adversário entrando (v92)
    maoInicial: null,    // 8 cartas iniciais desdobrando (v102)
    maoInicialTimer: null,
    voltandoUids: {},   // vencidas minhas descendo pra mão (v101)
    entradaTimers: [],  // etapas da entrada pela esquerda (v92)
    faseAnterior: null, // fase anterior (som do fim da rodada, v60)
    fimRodadaChave: '', // fim de rodada já anunciado com som (v60)
    vencedorEl: null,   // nó persistente da animação de vencedor
    vencedorTimers: [], // etapas da panela (redesenho não reinicia)
    vencedorPronta: false, // nome já apareceu: tocar fecha
    vencedorSeq: -1,    // ação da 2ª estrela já apresentada
    buscaCodigo: null,
    codigoCandidatos: null,
    videoAberto: false, // reprodutor do vídeo "como jogar" (v68)
    videoCarregando: null,
    videoBlobUrl: null,
    videoFeedbackTimer: null,
    videoCapituloTimer: null,
    videoToqueTimer: null,
    videoToqueLado: null,
    videoToqueQuando: 0,
    teste: null,         // sala de teste XXX (v83/v85): {selecoes,
                         // historico, visto, replay} — só memória
    testeConfig: null,   // rascunho da configuração do teste
    retomandoSalva: false // reabriu a página: retomando a sala
  };
  try {
    /* cor guardada da paleta antiga migra pra equivalente das 8 */
    var corGuardada = corMigrada(localStorage.getItem('pipoca-cor'));
    if (corGuardada) {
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
    var videoAberto = $modal.querySelector('video.video-jogador-video');
    if (videoAberto) videoAberto.pause();
    ui.videoAberto = false;
    stopScanner();
    ui.conviteAberto = false;
    $modal.className = 'modal';
    $modal.innerHTML = '';
  }
  $modal.addEventListener('click', function (ev) {
    if (ev.target === $modal) closeModal(); // tocar fora fecha
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (replayTesteAtivo() && !ui.vencedorEl) {
      concluirReplayTeste(true);
    } else if (ui.vencedorEl && ui.vencedorPronta) fecharVencedor();
    else if ($modal.classList.contains('aberto')) closeModal();
    else if (ui.evidenciaUid) {
      ui.evidenciaUid = null;
      render();
    }
  });
  /* Tamanho da tela: a MESA acompanha a área visível de fato
     (visualViewport): no Safari do iPhone a barra de endereço
     come parte da altura; sem isso a mesa rolava e o conteúdo
     ficava abaixo da dobra. --altura-visivel/--largura-visivel
     atualizam a cada mudança da barra. (A borda laranja da vez
     saiu na v20: não acertava o entorno da tela no aparelho.)
     v43: deitar o celular ajustava, mas voltar pro retrato
     desconfigurava. Causa: orientationchange dispara ANTES de
     o Safari assentar innerWidth/visualViewport/dvh novos, e
     o handler antigo só gravava a altura daquele instante, sem
     redesenhar depois — a geometria inline do leque (passo/
     ângulo calculados em JS) e a altura da mesa ficavam com
     as medidas da paisagem ou de um instante de transição, e
     o scroll da paisagem podia ficar retido. Correção: toda
     mudança de tamanho/orientação agenda reconferências depois
     de assentar (quadro seguinte + 60/180/400/800ms); cada uma
     regrava as medidas, zera o scroll da mesa, força reflow
     (dvh/vw recalculam) e só redesenha se a medida mudou desde
     o último desenho da mesa — retrato final = retrato inicial,
     sem redesenhos repetidos na mesma medida. */
  function medidaTelaAtual() {
    var vv = window.visualViewport;
    return {
      largura: vv ? vv.width : window.innerWidth,
      altura: vv ? vv.height : window.innerHeight,
      topo: vv ? vv.offsetTop : 0,
      esquerda: vv ? vv.offsetLeft : 0
    };
  }
  /* v44: no CELULAR o jogo é só em pé (retrato); paisagem só no
     iPad/tablet. Onde o navegador deixa, trava em retrato com
     screen.orientation.lock (Android instalado/tela cheia). O
     Safari do iPhone não oferece essa trava numa página: se a
     pessoa deitar o celular, um aviso em tela cheia pede pra
     virar de volta e bloqueia o jogo até voltar pro retrato —
     atrás dele, o layout fica contido na coluna de retrato.
     Tablet não entra em nada disso: deitado continua jogando. */
  var $avisoRetrato = document.getElementById('aviso-retrato');
  function ehCelularAtual() {
    var tela = window.screen || {};
    var larguraTela = tela.width || window.innerWidth;
    var alturaTela = tela.height || window.innerHeight;
    var temToque = (navigator.maxTouchPoints || 0) > 0 ||
      (window.matchMedia &&
        window.matchMedia('(pointer: coarse)').matches);
    return aparelhoCelular(Math.min(larguraTela, alturaTela),
      temToque, navigator.userAgent);
  }
  function tentarTravarRetratoCelular() {
    if (!ehCelularAtual()) return;
    var orientacao = window.screen && window.screen.orientation;
    if (!orientacao || typeof orientacao.lock !== 'function') return;
    try {
      var resultado = orientacao.lock('portrait');
      if (resultado && resultado.catch) {
        resultado.catch(function () { /* sem trava aqui: aviso cobre */ });
      }
    } catch (e) { /* idem */ }
  }
  var celularDeitadoAnterior = false;
  function atualizarAvisoRetrato(medida) {
    var focado = document.activeElement;
    var digitando = !!(focado && focado.matches &&
      focado.matches('input, textarea')) ||
      document.body.classList.contains('teclado-aberto');
    var tipoOrientacao = window.screen && window.screen.orientation &&
      window.screen.orientation.type;
    var deitado = ehCelularAtual() && celularDeitado(
      medida.largura, medida.altura, tipoOrientacao, digitando);
    document.body.classList.toggle('celular-paisagem', deitado);
    if ($avisoRetrato) {
      $avisoRetrato.classList.toggle('oculta', !deitado);
      $avisoRetrato.setAttribute('aria-hidden',
        deitado ? 'false' : 'true');
    }
    if (deitado && !celularDeitadoAnterior) {
      tentarTravarRetratoCelular();
    }
    celularDeitadoAnterior = deitado;
    return deitado;
  }
  function chaveMedidaTela(medida) {
    return Math.round(medida.largura) + 'x' +
      Math.round(medida.altura);
  }
  function ajustarTelaVisivel() {
    var medida = medidaTelaAtual();
    document.documentElement.style.setProperty(
      '--altura-visivel', medida.altura + 'px');
    document.documentElement.style.setProperty(
      '--largura-visivel', medida.largura + 'px');
    document.documentElement.style.setProperty(
      '--topo-visivel', (medida.topo || 0) + 'px');
    document.documentElement.style.setProperty(
      '--esquerda-visivel', (medida.esquerda || 0) + 'px');
    var esc = escalaTela(medida.largura, medida.altura);
    document.documentElement.style.setProperty(
      '--esc', esc.toFixed(3));
    document.documentElement.style.setProperty('--esc-home',
      Math.min(esc, Math.max(1, medida.altura / 760)).toFixed(3));
    atualizarAvisoRetrato(medida);
    return medida;
  }
  var ultimaMedidaMesa = '';
  var ajusteTelaTimers = [];
  var ajusteTelaRaf = 0;
  function conferirTelaVisivel() {
    var medida = ajustarTelaVisivel();
    /* v70: nenhuma tela guarda scroll da página (inicial, sala
       ou mesa); só painéis/listas rolam por dentro. */
    if (window.scrollX || window.scrollY) window.scrollTo(0, 0);
    if (document.documentElement.scrollTop) {
      document.documentElement.scrollTop = 0;
    }
    if (document.body && document.body.scrollTop) {
      document.body.scrollTop = 0;
    }
    if (!(ui.role && ui.view && ui.view.phase !== 'lobby')) return;
    void document.body.offsetHeight; /* reflow: dvh/vw novos */
    if (chaveMedidaTela(medida) === ultimaMedidaMesa) return;
    render(); /* renderGame regrava ultimaMedidaMesa */
  }
  function agendarConferenciaTela() {
    ajustarTelaVisivel();
    ajusteTelaTimers.forEach(clearTimeout);
    ajusteTelaTimers = [];
    if (ajusteTelaRaf) cancelAnimationFrame(ajusteTelaRaf);
    ajusteTelaRaf = requestAnimationFrame(function () {
      ajusteTelaRaf = 0;
      conferirTelaVisivel();
    });
    [60, 180, 400, 800].forEach(function (ms) {
      ajusteTelaTimers.push(setTimeout(conferirTelaVisivel, ms));
    });
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize',
      agendarConferenciaTela);
    window.visualViewport.addEventListener('scroll',
      ajustarTelaVisivel);
  }
  window.addEventListener('orientationchange',
    agendarConferenciaTela);
  window.addEventListener('resize', agendarConferenciaTela);
  if (window.screen && window.screen.orientation &&
      window.screen.orientation.addEventListener) {
    window.screen.orientation.addEventListener('change',
      agendarConferenciaTela);
  }
  if (window.matchMedia) {
    var retratoMq = window.matchMedia('(orientation: portrait)');
    if (retratoMq.addEventListener) {
      retratoMq.addEventListener('change', agendarConferenciaTela);
    } else if (retratoMq.addListener) {
      retratoMq.addListener(agendarConferenciaTela);
    }
  }
  ajustarTelaVisivel();
  tentarTravarRetratoCelular();
  /* o toque pode liberar a trava onde o carregamento não libera
     (tela cheia/instalado); no Safari ela nem existe e o aviso
     de virar de volta é quem segura o celular em pé */
  document.addEventListener('pointerdown',
    tentarTravarRetratoCelular, { passive: true });
  document.addEventListener('fullscreenchange',
    tentarTravarRetratoCelular);
  /* v70: arrastar pra cima/baixo não move a tela em nenhum
     aparelho (sem rolagem nem quique da página). O gesto só
     passa onde a rolagem é intencional e ainda há conteúdo
     naquela direção: painel do Como jogar, janela aberta e
     lista de quem já entrou. Arrastar cartas usa pointer
     events e não é afetado. */
  var toqueRolagemY = null;
  function rolagemInternaPermitida(ev, deltaY) {
    var el = ev.target && ev.target.closest
      ? ev.target.closest(
          '.regras-painel, .modal-caixa, .chips-entrou')
      : null;
    while (el) {
      if (el.scrollHeight > el.clientHeight + 1) {
        if (deltaY > 0) return el.scrollTop > 0;
        if (deltaY < 0) {
          return el.scrollTop + el.clientHeight <
            el.scrollHeight - 1;
        }
        return false;
      }
      el = el.parentElement && el.parentElement.closest
        ? el.parentElement.closest(
            '.regras-painel, .modal-caixa, .chips-entrou')
        : null;
    }
    return false;
  }
  document.addEventListener('touchstart', function (ev) {
    toqueRolagemY = ev.touches && ev.touches[0]
      ? ev.touches[0].clientY : null;
  }, { passive: true });
  document.addEventListener('touchmove', function (ev) {
    if (!ev.touches || !ev.touches[0] ||
        toqueRolagemY == null) return;
    var deltaY = ev.touches[0].clientY - toqueRolagemY;
    if (!rolagemInternaPermitida(ev, deltaY)) ev.preventDefault();
  }, { passive: false });
  document.addEventListener('touchend', function () {
    toqueRolagemY = null;
  }, { passive: true });
  document.addEventListener('touchcancel', function () {
    toqueRolagemY = null;
  }, { passive: true });
  document.addEventListener('wheel', function (ev) {
    if (!rolagemInternaPermitida(ev, -ev.deltaY)) {
      ev.preventDefault();
    }
  }, { passive: false });
  document.addEventListener('gesturestart', function (ev) {
    ev.preventDefault();
  }, { passive: false });
  /* teclado aberto encolhe a área visível: a inicial compacta
     (logo menor, atalhos escondidos) pra continuar cabendo */
  document.addEventListener('focusin', function (ev) {
    if (ev.target && ev.target.matches &&
        ev.target.matches('input, textarea')) {
      document.body.classList.add('teclado-aberto');
      ajustarTelaVisivel();
    }
  });
  document.addEventListener('focusout', function (ev) {
    if (ev.target && ev.target.matches &&
        ev.target.matches('input, textarea')) {
      document.body.classList.remove('teclado-aberto');
      agendarConferenciaTela();
    }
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
    return !!ui.retomandoSalva ||
      !!(ui.role && ui.view && ui.view.phase !== 'lobby');
  }
  function verificarAtualizacao(forcar) {
    if (ui.teste) return; /* teste local: sem rede */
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
  /* Sem nome, Criar/Entrar ficam cinza (aria-disabled, continuam
     tocáveis) e a frase "Preencha seu nome para entrar" já fica
     visível desde a abertura. Insistir tocando faz a frase
     piscar/brilhar, o campo ganha borda dourada e o foco, sem
     executar a ação (v81, prévia aprovada). */
  var destacaNomeTimer = null;
  function avisarFaltaNome() {
    var aviso = document.getElementById('aviso-nome');
    if (aviso) {
      aviso.classList.remove('oculta');
      aviso.classList.remove('brilha');
      void aviso.offsetWidth; /* reinicia a piscada a cada toque */
      aviso.classList.add('brilha');
    }
    var campo = document.getElementById('nome');
    if (campo) {
      campo.classList.add('destaca-nome');
      clearTimeout(destacaNomeTimer);
      destacaNomeTimer = setTimeout(function () {
        campo.classList.remove('destaca-nome');
      }, 1200);
      campo.focus();
    }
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
    /* o bloco inteiro do Criar (composto com a Escalada dentro)
       descinza/cinza na hora ao digitar/apagar o nome (v81) */
    var composto = document.querySelector('.criar-composto');
    if (composto) composto.classList.toggle('cinza-sem-nome', !ok);
    var aviso = document.getElementById('aviso-nome');
    if (aviso) aviso.classList.toggle('oculta', ok);
    atualizarBotaoEntrarCodigo();
  }
  function codigoCompleto(texto) {
    /* XXX também completa o campo: abre a sala de teste (v83),
       nunca uma busca de sala de verdade */
    return !!normalizeRoomCode(texto) || ehCodigoTeste(texto);
  }
  function atualizarBotaoEntrarCodigo() {
    var btn = document.querySelector('[data-action="entrar-com-codigo"]');
    if (!btn) return;
    /* Entrar só vale com o código completo: incompleto fica
       cinza, continua tocável e treme o campo (v81, prévia) */
    var completo = codigoCompleto(ui.codigoDigitado);
    btn.classList.toggle('incompleto', !completo);
    if (completo) btn.removeAttribute('aria-disabled');
    else btn.setAttribute('aria-disabled', 'true');
  }
  /* Popup "Entrar numa sala" (v81, prévia aprovada; v82 caixa
     alinhada no topo, não centrada): janelinha na frente, com o
     fundo apagado/borrado, em vez de expandir na tela inicial.
     Usa o MESMO véu único do modal: câmera, busca e resultados
     substituem o conteúdo sem empilhar véus, e cancelar/voltar
     reabre o popup com o código preservado em
     ui.codigoDigitado. */
  function abrirPopupEntrar() {
    if (!nomePreenchido()) {
      closeModal();
      avisarFaltaNome();
      return;
    }
    openModal('<div class="entrar-popup" role="dialog" ' +
      'aria-label="Entrar numa sala">' +
      '<h2>Entrar numa sala</h2>' +
      '<input class="entrada codigo-sala-input" maxlength="3" ' +
      'placeholder="ABC" aria-label="Código da sala" value="' +
      esc(ui.codigoDigitado || '') +
      '" autocomplete="off" autocapitalize="characters" ' +
      'spellcheck="false" enterkeyhint="go">' +
      '<button type="button" class="botao grande codigo-entrar" ' +
      'data-action="entrar-com-codigo">Entrar</button>' +
      '<button type="button" class="botao secundario ler-qr" ' +
      'data-action="ler-qr" data-ler-qr>Ler QR Code</button>' +
      '<button type="button" class="botao fantasma" ' +
      'data-action="fechar-popup-entrar">Cancelar</button></div>',
      'modal-entrar');
    var codigo = $modal.querySelector('.codigo-sala-input');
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
      /* foco no mesmo toque: o teclado abre e o popup, alinhado
         no topo da área visível (visualViewport), não pula nem
         fica coberto (v82) */
      codigo.focus();
    }
    atualizarBotaoEntrarCodigo();
  }
  /* ---------- sala de teste secreta XXX (v83) ----------
     Digitar XXX em "Entrar numa sala" abre esta configuração:
     quantidade par (2/4/6) e nomes editáveis. Começar cria a
     partida LOCAL com o motor de verdade (Escalada como está
     configurada na inicial) e um peer sem rede: send vazio,
     sem MQTT, sem persistGame (guardado), sem tocar na partida
     salva nem nas configurações. Na mesa, cada toque no
     botãozinho de cores no topo avança direto pra tela do
     próximo jogador, em ciclo (v94, sem popup de escolha;
     myId do peer local): nome,
     mão, Panela e indicação de vez passam a ser daquela
     pessoa, com a seleção de cada um guardada em memória.
     Sair volta à inicial sem resíduo. */
  function lerConfigTeste() {
    var cfg = ui.testeConfig;
    if (!cfg) return;
    Array.prototype.forEach.call(
      $modal.querySelectorAll('.teste-nome-input'),
      function (input, i) { cfg.nomes[i] = input.value; });
  }
  function coresConfigTeste() {
    var cfg = ui.testeConfig;
    var state = criarEstadoTeste(
      cfg.nomes.slice(0, cfg.quantidade), ui.escaladaCriar,
      corParaEntrar(), 1);
    return state ? state.players.map(function (p) {
      return playerColorInfo(p.color).hex;
    }) : [];
  }
  function abrirConfigTeste() {
    ui.testeConfig = { quantidade: 2, nomes: [
      myName() || 'Jogador 1', 'Jogador 2', 'Jogador 3',
      'Jogador 4', 'Jogador 5', 'Jogador 6'] };
    renderConfigTeste();
  }
  function renderConfigTeste() {
    var cfg = ui.testeConfig;
    if (!cfg) return;
    var cores = coresConfigTeste();
    var quantidades = [2, 4, 6].map(function (q) {
      return '<button type="button" class="botao mini' +
        (cfg.quantidade === q ? ' ligado' : '') +
        '" data-action="teste-quantidade" data-qtd="' + q +
        '" aria-pressed="' + (cfg.quantidade === q) + '">' + q +
        '</button>';
    }).join('');
    var nomes = cfg.nomes.slice(0, cfg.quantidade)
      .map(function (nome, i) {
        return '<div class="teste-nome-linha">' +
          '<span class="cor-bolinha grande teste-cor" ' +
          'style="background-color:' + (cores[i] || '#888') +
          '"></span>' +
          '<input class="entrada teste-nome-input" maxlength="30" ' +
          'value="' + esc(nome) + '" aria-label="Nome do jogador ' +
          (i + 1) + '" autocomplete="off" spellcheck="false">' +
          '</div>';
      }).join('');
    openModal('<div class="teste-config" role="dialog" ' +
      'aria-label="Sala teste"><h2>Sala teste</h2>' +
      '<div class="teste-quantidades">' + quantidades + '</div>' +
      nomes +
      '<button type="button" class="botao grande comecar" ' +
      'data-action="teste-comecar">Começar</button>' +
      '<button type="button" class="botao fantasma" ' +
      'data-action="teste-cancelar">Cancelar</button></div>',
      'modal-entrar modal-teste');
    Array.prototype.forEach.call(
      $modal.querySelectorAll('.teste-nome-input'),
      function (input) {
        input.addEventListener('input', function () {
          lerConfigTeste();
          var novas = coresConfigTeste();
          Array.prototype.forEach.call(
            $modal.querySelectorAll('.teste-cor'),
            function (dot, i) {
              if (novas[i]) dot.style.backgroundColor = novas[i];
            });
        });
      });
  }
  function iniciarTeste() {
    lerConfigTeste();
    var cfg = ui.testeConfig;
    if (!cfg) return;
    var state = criarEstadoTeste(
      cfg.nomes.slice(0, cfg.quantidade), ui.escaladaCriar,
      corParaEntrar());
    if (!state) return;
    cancelCodeLookup();
    if (ui.buscaCodigo) ui.buscaCodigo.cancelada = true;
    stopRelay(); /* teste é local: nenhum MQTT */
    cancelarReplayTeste();
    ui.teste = { selecoes: {}, historico: [], visto: {},
      replay: null };
    ui.testeConfig = null;
    ui.codigoDigitado = '';
    ui.selecionadas = [];
    ui.declararConfirmadas = {};
    ui.declararAtualUid = null;
    ui.declararMexeu = false;
    ui.declararReabertaSemMudar = false;
    limparTimerDeclarar();
    ui.evidenciaUid = null;
    ui.evidenciaOrigem = null;
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.foraVoltandoUid = null;
    ui.animando = false;
    limparVoltou();
    ui.placarVisivel = false;
    ui.insuperavelChave = '';
    ui.insuperavelAte = 0;
    ui.insuperavelAbriu = '';
    ui.qrAberto = false;
    ui.conviteAberto = false;
    ui.faseAnterior = null;
    ui.fimRodadaChave = '';
    ui.ultimoEventoSeq = -1;
    fecharVencedor();
    ui.role = 'peer';
    ui.myId = state.players[0].id;
    ui.peer = makePeer({
      peerId: 'teste',
      myId: ui.myId,
      name: state.players[0].name,
      local: true, /* sem rede: nada sai do aparelho */
      send: function () {},
      onChange: onPeerChange
    });
    closeModal();
    ui.peer.setGenesis(state);
    doAction({ type: 'start' }); /* sorteio e distribuição reais */
    requestWakeLock();
  }
  /* v94: tocar na bolinha de cores troca direto pro próximo
     usuário, em ciclo — mesmo caminho de troca/replay que a
     escolha no popup disparava (trocarTelaTeste). Durante o
     replay o toque não troca: a fila termina (ou Pular)
     antes de liberar, como já era com o popup. */
  function trocarParaProximaTelaTeste() {
    if (!ui.teste || !ui.peer || !ui.peer.state ||
        replayTesteAtivo()) return;
    var proximo = proximaTelaTeste(ui.peer.state.players, ui.myId);
    if (proximo) trocarTelaTeste(proximo);
  }
  function trocarTelaTeste(id) {
    if (!ui.teste || !ui.peer || !ui.peer.state ||
        replayTesteAtivo()) return;
    var jogador = findPlayer(ui.peer.state, id);
    if (!jogador) return;
    if (id === ui.myId) { closeModal(); return; }
    /* v85: o que aconteceu enquanto esta tela não estava sendo
       vista reproduz antes da vez/interação dela */
    var filaReplay = replayPendenteTeste(ui.teste.historico,
      ui.teste.visto[id], id);
    /* guarda a seleção de quem estava na tela e restaura a de
       quem entra: cada um mantém a sua, como em aparelhos
       separados */
    ui.teste.selecoes[ui.myId] = {
      selecionadas: ui.selecionadas.map(function (sel) {
        return { uid: sel.uid, declared: sel.declared,
          frente: !!sel.frente };
      }),
      declararConfirmadas: Object.assign({}, ui.declararConfirmadas),
      declararAtualUid: ui.declararAtualUid
    };
    var guardada = ui.teste.selecoes[id] || {};
    ui.myId = id;
    ui.peer.myId = id;
    ui.peer.name = jogador.name;
    ui.selecionadas = (guardada.selecionadas || []).map(
      function (sel) {
        return { uid: sel.uid, declared: sel.declared,
          frente: !!sel.frente };
      });
    ui.declararConfirmadas =
      Object.assign({}, guardada.declararConfirmadas || {});
    ui.declararAtualUid = guardada.declararAtualUid || null;
    ui.declararMexeu = false;
    ui.declararReabertaSemMudar = false;
    limparTimerDeclarar();
    ui.evidenciaUid = null;
    ui.evidenciaOrigem = null;
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.foraVoltandoUid = null;
    ui.animando = false;
    cancelarMaoInicial();
    ui.jogarDesde = 0;
    ui.jogarAssinatura = '';
    closeModal();
    if (filaReplay.length) {
      iniciarReplayTeste(id, filaReplay);
      return;
    }
    ui.teste.visto[id] = ui.peer.state.seq;
    refreshView();
    render();
    /* trocou pra quem perdeu a trinca de 16 depois da
       apresentação: a escolha do passe abre como abriria na
       tela dele */
    if (ui.view && ativaInsuperavel(ui.view) &&
        minhaVez(ui.view) && !apresentandoInsuperavel(ui.view)) {
      terminarApresentacaoInsuperavel();
    }
  }

  /* ---------- replay ao trocar de tela no teste (v85) ----------
     A fila guarda foto do estado depois de cada ação pública;
     cada passo desenha a mesa NA PERSPECTIVA de quem entrou
     (viewFor da foto: mão/Panela dele, formação da época, sem
     contagem alheia nem detalhe privado do passe) e dispara os
     mesmos avisos/animações que ele veria na sala real —
     formação no centro, toast de quem jogou/superou/passou,
     Evoluiu/Estourou pra quem foi superado, voo pra fora pro
     dono, apresentação da trinca de 16, fim de rodada com som
     e a panela do vencedor. Um véu transparente captura os
     toques (mesa/cabeçalho inertes, Jogar/Passar/seleção nem
     aparecem) e a faixa "Revendo N de M" tem Pular. Só depois
     da fila a mesa final desenha com vez, som/borda da vez e
     interação. Nada disto roda fora do teste: todas as guardas
     passam por replayTesteAtivo(), que exige ui.teste. */
  function replayTesteAtivo() {
    return !!(ui.teste && ui.teste.replay);
  }
  function limparVooForaTeste() {
    ui.vooForaTimers.forEach(clearTimeout);
    ui.vooForaTimers = [];
    document.querySelectorAll('.carta-voadora-fora')
      .forEach(function (e) { e.remove(); });
  }
  function mostrarFaixaReplayTeste() {
    var velha = document.getElementById('teste-replay');
    if (velha) velha.remove();
    var veu = document.createElement('div');
    veu.id = 'teste-replay';
    veu.className = 'teste-replay';
    veu.innerHTML = '<div class="teste-replay-faixa" ' +
      'role="status" aria-live="polite">' +
      '<span class="teste-replay-texto">Revendo o que ' +
      'aconteceu</span>' +
      '<button type="button" class="teste-replay-pular" ' +
      'data-action="teste-replay-pular">Pular</button></div>';
    document.body.appendChild(veu);
    document.body.classList.add('replay-teste');
  }
  function atualizarFaixaReplayTeste() {
    var replay = ui.teste && ui.teste.replay;
    var texto = document.querySelector('.teste-replay-texto');
    if (!replay || !texto) return;
    texto.textContent = 'Revendo ' + (replay.indice + 1) +
      ' de ' + replay.fila.length;
  }
  function removerFaixaReplayTeste() {
    var veu = document.getElementById('teste-replay');
    if (veu) veu.remove();
    document.body.classList.remove('replay-teste');
  }
  /* sair do teste / começar outro: nenhum timer nem véu sobra */
  function cancelarReplayTeste() {
    cancelarMaoInicial();
    var replay = ui.teste && ui.teste.replay;
    if (replay && replay.timer) clearTimeout(replay.timer);
    if (ui.teste) ui.teste.replay = null;
    removerFaixaReplayTeste();
    esconderEstouro();
    limparVooForaTeste();
    limparEntradaAdversario();
  }
  function iniciarReplayTeste(id, fila) {
    ui.teste.replay = { jogadorId: id, fila: fila, indice: 0,
      timer: null };
    /* animação da tela anterior não atravessa pra esta: a dela
       é a da fila (o vencedor, por exemplo, nasce de novo no
       passo dele) */
    esconderEstouro();
    fecharVencedor();
    limparVooForaTeste();
    limparEntradaAdversario();
    $toast.classList.remove('show');
    limparVoltou();
    ui.voltouSeq = -1;
    ui.insuperavelChave = '';
    ui.insuperavelAte = 0;
    ui.insuperavelAbriu = '';
    /* vez e fim de rodada anunciam de novo na perspectiva de
       quem entrou, no passo/fim certos — não na troca */
    ui.vezAtiva = false;
    ui.vezDesde = 0;
    ui.faseAnterior = 'playing';
    ui.fimRodadaChave = '';
    mostrarFaixaReplayTeste();
    executarPassoReplayTeste();
  }
  function anunciarReplayTeste(item, view, duracao) {
    var ev = view.lastEvent;
    if (!ev) return;
    var efeitos = efeitosReplayTeste(item, view.youId);
    var ms = duracao == null ? 4200 : duracao + 600;
    if (efeitos.vencedor) {
      esconderEstouro();
      mostrarVencedor(nomeDoJogador(view, ev.actorId),
        corDoJogador(view, ev.actorId), item.seq);
      return;
    }
    if (ev.kind === 'sorteio') {
      toastHtml('Sorteio: ' + nomeCorToastHtml(
        nomeDoJogador(view, ev.starterId),
        corDoJogador(view, ev.starterId)) + ' começa!', ms);
    } else if (ev.kind === 'novaRodada') {
      toastHtml('Rodada ' + ev.round + ': ' + nomeCorToastHtml(
        nomeDoJogador(view, ev.starterId),
        corDoJogador(view, ev.starterId)) + ' abre.', ms);
    } else if (ev.kind === 'play') {
      /* v92: com a entrada pela esquerda, o estouro espera o
         pouso (callback da entrada); sem entrada, imediato */
      if (efeitos.estouro && ev.estouradas &&
          ui.entradaSeq !== item.seq) {
        animarEstouro(ev.estouradas);
      }
      if (efeitos.insuperavel) {
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) + ' jogou ' +
          esc(formacaoEventoTexto(ev.formacao)) +
          ' — formação insuperável, ganhou a disputa!' +
          (view.currentId === view.youId
            ? ' Você passa.' : ''), 3600);
      } else if (ev.superouId && ev.actorId !== view.youId) {
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) + ' superou a formação de ' +
          nomeCorToastHtml(nomeDoJogador(view, ev.superouId),
            corDoJogador(view, ev.superouId)) + '.', ms);
      } else if (!ev.vitoria && ev.actorId !== view.youId) {
        /* abertura sem superado não tem toast na sala real (a
           formação aparece ao vivo); no replay o aviso diz quem
           jogou o quê, senão o passo é só a carta no centro */
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) + ' jogou ' +
          esc(formacaoEventoTexto(ev.formacao)) + '.', ms);
      }
      if (ev.vitoria && ev.actorId !== view.youId &&
          view.phase !== 'matchEnd') {
        toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
          corDoJogador(view, ev.actorId)) +
          ' ficou sem Pipoca dentro e venceu a rodada!', ms);
      }
    } else if (ev.kind === 'pass' && ev.actorId !== view.youId) {
      /* o voo pra fora (se o dono é quem revê) foi capturado
         antes do redesenho do passo, como na sala real */
      toastHtml(nomeCorToastHtml(nomeDoJogador(view, ev.actorId),
        corDoJogador(view, ev.actorId)) + ' passou.', ms);
    }
  }
  function executarPassoReplayTeste() {
    var replay = ui.teste && ui.teste.replay;
    if (!replay) return;
    if (replay.indice >= replay.fila.length) {
      concluirReplayTeste(false);
      return;
    }
    var item = replay.fila[replay.indice];
    var efeitos = efeitosReplayTeste(item, replay.jogadorId);
    /* v99: a mesa de quem revê, como ela estava ANTES da
       ação, é a base da animação — desenhada aqui, no mesmo
       fôlego, sem pintar: na abertura não há carta nenhuma
       e a nova surge entrando pela esquerda até pousar;
       superando, as antigas são as que estavam na mesa (não
       a tela final de quem jogou, que o primeiro passo
       capturava e duplicava a carta) */
    if (item.estadoAntes) {
      ui.view = viewFor(item.estadoAntes, replay.jogadorId,
        presenceMap());
      ui.state = item.estadoAntes;
      render();
    }
    /* passe que devolve a formação pro dono: captura os clones
       do centro AINDA desenhado (passo anterior ou mesa de quem
       estava na tela — o centro é o mesmo) antes de redesenhar
       o passo, igual ao anunciarEvento da sala real */
    if (efeitos.vooFora) animarFormacaoPraFora();
    var viewPasso = viewFor(item.estado, replay.jogadorId,
      presenceMap());
    /* v92/v100: captura a formação anterior ainda desenhada;
       a nova entra pela esquerda sobre ela (ou já cobre, se
       quem revê venceu) e as superadas descem ao meio e
       evoluem ali, como na sala real */
    var evPasso = viewPasso.lastEvent;
    if (evPasso && evPasso.kind === 'play' && !evPasso.vitoria &&
        (evPasso.actorId !== replay.jogadorId ||
         evPasso.superouId)) {
      animarEntradaAdversario(viewPasso, item.seq, null,
        evPasso.actorId === replay.jogadorId);
    }
    cancelarMaoInicial();
    detectarMaoInicial(viewPasso);
    ui.view = viewPasso;
    ui.state = item.estado;
    if (efeitos.estouro) {
      /* borda laranja nas que voltaram pra dentro, contando do
         replay (não do momento em que a ação aconteceu) */
      ui.voltouSeq = -1;
      registrarVoltou(item.estado, { kind: 'action' });
    }
    atualizarFaixaReplayTeste();
    render();
    var reduzido = !!(window.matchMedia &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var duracao = duracaoReplayTeste(item, replay.jogadorId,
      reduzido);
    anunciarReplayTeste(item, ui.view, duracao);
    function avancar() {
      if (!ui.teste || ui.teste.replay !== replay) return;
      replay.timer = null;
      ui.teste.visto[replay.jogadorId] = item.seq;
      replay.indice += 1;
      executarPassoReplayTeste();
    }
    if (duracao == null) {
      /* vencedor: espera o toque que fecha a animação, como na
         sala real; só então o replay continua/termina */
      (function esperarVencedor() {
        if (!ui.teste || ui.teste.replay !== replay) return;
        if (!ui.vencedorEl) { avancar(); return; }
        replay.timer = setTimeout(esperarVencedor, 200);
      })();
    } else {
      replay.timer = setTimeout(avancar, duracao);
    }
  }
  function concluirReplayTeste(pulou) {
    var replay = ui.teste && ui.teste.replay;
    if (!replay) return;
    if (replay.timer) clearTimeout(replay.timer);
    ui.teste.replay = null;
    removerFaixaReplayTeste();
    if (pulou) {
      esconderEstouro();
      fecharVencedor();
      limparVooForaTeste();
      limparEntradaAdversario();
      $toast.classList.remove('show');
    }
    if (!ui.peer || !ui.peer.state) return;
    ui.teste.visto[replay.jogadorId] = ui.peer.state.seq;
    ui.ultimoEventoSeq = ui.peer.state.seq;
    ui.teste.historico = podarHistoricoTeste(
      ui.teste.historico, ui.teste.visto,
      ui.peer.state.players.map(function (pl) { return pl.id; }));
    ui.vezAtiva = false;
    ui.vezDesde = 0;
    refreshView();
    if (pulou && ui.view &&
        (ui.view.phase === 'roundEnd' ||
         ui.view.phase === 'matchEnd')) {
      /* pulou a fila: sem som de fim de rodada atrasado */
      ui.fimRodadaChave = ui.view.phase + ':' + ui.view.round +
        ':' + ui.view.roundWinnerId;
    }
    render();
    /* trinca de 16 esperando quem entrou: se o replay mostrou
       a apresentação inteira, a escolha do passe abre já; se
       pulou, a apresentação de 3s roda agora, como na troca
       sem replay */
    if (ui.view && ativaInsuperavel(ui.view) &&
        minhaVez(ui.view)) {
      if (!pulou) {
        ui.insuperavelChave = chaveInsuperavel(ui.view);
        ui.insuperavelAte = 0;
        ui.insuperavelAbriu = '';
        terminarApresentacaoInsuperavel();
      } else if (!apresentandoInsuperavel(ui.view)) {
        terminarApresentacaoInsuperavel();
      }
    }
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
   * cada metade já diz o nível, clareando do amarelo escuro ao
   * branco: N1 frente 180°, N2 frente 0°, N3 verso 0° e N4 verso
   * 180°. Sem as imagens, a
   * carta vira um bloco com os valores — o jogo continua jogável. */
  function cartasImg() {
    return global.PIPOCA_CARTAS || null;
  }
  function cartaSrc(card) {
    var dados = cartasImg();
    if (!dados || !dados.deck || !dados.deck[card.idx]) return null;
    return nivelCarta(card) <= 2 ? dados.deck[card.idx].frente
      : dados.deck[card.idx].verso;
  }
  function cartaGirada(card) {
    var nivel = nivelCarta(card);
    return nivel === 1 || nivel === 4;
  }
  function cartaRotulo(card, declared) {
    var v = cardValues(card.idx);
    var nivel = nivelCarta(card);
    if (nivel === 1) return 'Pipoca ' + v.n1;
    if (nivel === 2) return 'Pipoca ' + v.n2;
    if (nivel === 3) {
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
    /* v103: sem símbolo de check no canto das escolhidas —
       já está claro que elas estão lá em cima (pedido dele);
       fica só o brilho da classe selecionada */
    var miolo = src
      ? '<img class="carta-img' + (cartaGirada(card) ? ' girada' : '') +
        '" src="' + src + '" alt="" draggable="false">'
      : '<span class="carta-sem-img">' +
        (nivelCarta(card) === 1 ? v.n1
          : nivelCarta(card) === 2 ? v.n2
          : nivelCarta(card) === 3 ? v.n3[0] + ' · ' + v.n3[1] : '?') +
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
      miolo + (opts.extraHtml || '') + '</' + tag + '>';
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
    if (ui.teste && ui.peer && ui.peer.state) {
      /* teste local: ninguém está desconectado */
      ui.peer.state.players.forEach(function (p) { map[p.id] = true; });
      return map;
    }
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
    if (replayTesteAtivo()) return; /* passo do replay manda */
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
        ui.selecionadas = ui.view.phase === 'playing'
          ? ui.selecionadas.filter(function (s) {
              return dentroUids[s.uid];
            })
          : [];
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
    /* sala de teste nunca salva nem encosta na partida salva */
    if (ui.teste) return;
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
        name: ui.peer.name,
        /* seleção local também volta ao reabrir (cartas que não
           estiverem mais dentro são descartadas na restauração) */
        selecionadas: ui.selecionadas.map(function (sel) {
          return { uid: sel.uid, declared: sel.declared,
            frente: !!sel.frente };
        }),
        declararConfirmadas: ui.declararConfirmadas,
        declararAtualUid: ui.declararAtualUid
      }));
      /* estava numa sala: reabrir a página retoma sozinho (v80);
         sair de propósito limpa esta marca */
      localStorage.setItem('pipoca-retomar-v1', '1');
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
    try {
      localStorage.removeItem('pipoca-partida-v1');
      localStorage.removeItem('pipoca-retomar-v1');
    } catch (e) { /* ok */ }
  }
  function deveRetomarSalva() {
    try {
      return localStorage.getItem('pipoca-retomar-v1') === '1' &&
        !!savedGame();
    } catch (e) { return false; }
  }
  function onPeerChange(state, cause) {
    var estadoAntes = ui.state;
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
    if (ui.teste && cause.kind === 'action') {
      /* v85: guarda a ação pública pra replay nas outras telas;
         quem está na tela viu ao vivo */
      registrarHistoricoTeste(ui.teste.historico, state,
        cause.actor, estadoAntes);
      ui.teste.visto[ui.myId] = state.seq;
      ui.teste.historico = podarHistoricoTeste(
        ui.teste.historico, ui.teste.visto,
        state.players.map(function (pl) { return pl.id; }));
    }
    registrarVoltou(state, cause);
    anunciarEvento(state, cause);
    persistGame();
    if (ui.view) render();
  }
  function doAction(action) {
    if (replayTesteAtivo()) return false;
    if (maoInicialAtiva() && action &&
        (action.type === 'play' || action.type === 'pass' ||
         action.type === 'reorder')) return false;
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
    if (ev && ev.kind === 'play' &&
        (ev.superouId === ui.myId || ui.teste) &&
        ev.estouradas && state.seq !== ui.voltouSeq) {
      /* formação superada: as cartas recolhidas voltam pra dentro
         (N3 vira curinga N4 e quem já era curinga continua N4,
         reutilizável). Borda laranja escuro por 30s em cada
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
  /* v102 (mesma prévia aprovada no Nanatoridori, SEM o som de
     cartas batendo — ele não gostou; só o efeito visual): no
     começo da partida e de cada nova rodada, as 8 cartas
     iniciais saem do centro, uma a uma, desdobrando em leque
     até pousar na mão. Redesenho no meio continua de onde
     estava (atraso negativo); reconectar/restaurar/snapshot
     não repete (só ação ao vivo sorteio/novaRodada e replay).
     Enquanto desdobra, a mão não aceita gesto e a vez (frase,
     borda e som da vez) só aparece quando pousa. */
  var MAO_INICIAL_TOTAL = 1785;
  function maoInicialAtiva() {
    return !!(ui.maoInicial && ui.maoInicial.ate > Date.now());
  }
  function cancelarMaoInicial() {
    if (ui.maoInicialTimer) clearTimeout(ui.maoInicialTimer);
    ui.maoInicialTimer = null; ui.maoInicial = null;
  }
  function iniciarMaoInicial(chave) {
    if (!chave || (window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
      return false;
    }
    if (ui.maoInicial && ui.maoInicial.chave === chave) return true;
    cancelarMaoInicial();
    var inicio = Date.now();
    ui.maoInicial = { chave: chave, inicio: inicio,
      ate: inicio + MAO_INICIAL_TOTAL };
    ui.maoInicialTimer = setTimeout(function () {
      ui.maoInicialTimer = null; ui.maoInicial = null;
      if (ui.view) render();
    }, MAO_INICIAL_TOTAL + 60);
    return true;
  }
  function detectarMaoInicial(view) {
    if (!view || view.phase !== 'playing' || !view.you ||
        !view.you.dentro || view.you.dentro.length !== 8) {
      return false;
    }
    var ev = view.lastEvent || {};
    if (ev.kind !== 'sorteio' && ev.kind !== 'novaRodada') {
      return false;
    }
    return iniciarMaoInicial('mao-inicial:' + view.round + ':' +
      view.youId + ':' + view.you.dentro.map(function (c) {
        return c.uid;
      }).join(','));
  }
  function aplicarMaoInicial() {
    if (!maoInicialAtiva()) return;
    var leque = document.querySelector('.mao-leque');
    if (!leque) return;
    leque.classList.add('desdobrando-inicial');
    var cartas = leque.querySelectorAll('.carta.na-mao');
    if (cartas.length !== 8 || !cartas[0].animate) return;
    var decorrido = Date.now() - ui.maoInicial.inicio;
    var g = geometriaLeque(8), esc = g.escala;
    Array.prototype.forEach.call(cartas, function (el, i) {
      var d = i - g.meio, dx = d * g.passo;
      var ang = d * g.passoAng;
      var sobe = Math.abs(d) * Math.abs(d) * g.arco * esc;
      var atraso = 180 + i * 155 - decorrido;
      if (atraso + 520 <= 0) return;
      el.animate([
        { opacity: 0, transform: 'translateX(calc(-50% + 0px))' +
            ' translateY(' + (-235 * esc).toFixed(1) + 'px)' +
            ' rotate(0deg) rotateY(82deg) scale(.62)' },
        { opacity: 1, offset: .18,
          transform: 'translateX(calc(-50% + ' +
            (dx * .45).toFixed(1) + 'px)) translateY(' +
            (-150 * esc - sobe * .45).toFixed(1) + 'px) rotate(' +
            (ang * .45).toFixed(1) + 'deg) rotateY(38deg) scale(.88)' },
        { opacity: 1, transform: posicaoLeque(i, 8, false) }
      ], { duration: 520, delay: atraso,
        easing: 'cubic-bezier(.2,.85,.25,1.12)',
        fill: 'backwards' });
    });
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
    if (cause.kind === 'action') detectarMaoInicial(view);
    /* Fim da partida (2ª estrela): a panela de pressão estoura
       para TODOS — quem jogou e quem recebeu a jogada. Só na
       ação ao vivo que encerrou: reconectar/entrar com a partida
       já encerrada (snapshot) não repete a animação. */
    if (cause.kind === 'action' && ev.kind === 'play' &&
        ev.vitoria && view.phase === 'matchEnd' &&
        view.matchWinnerId === ev.actorId) {
      esconderEstouro();
      mostrarVencedor(nomeDoJogador(view, ev.actorId),
        corDoJogador(view, ev.actorId), state.seq);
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
      /* v92/v100: formação do adversário entra pela esquerda
         e pousa sobre a que estava na mesa por um tempo
         mínimo; vencendo eu, as minhas já cobrem as
         superadas. Elas descem por trás da vencedora até o
         meio da tela e evoluem ali, clareando; só então o
         dono vê o Evoluiu/Estourou de sempre. Só na ação ao
         vivo — reconectar/snapshot não repete. */
      var propria = ev.actorId === ui.myId;
      /* v101: com a animação, a evolução acontece na própria
         carta descendo pra mão — sem o Evoluiu/Estourou por
         cima duplicando a carta; sem animação (movimento
         reduzido/arrasto), o estouro de sempre aparece */
      var entrou = cause.kind === 'action' && !ev.vitoria &&
        (!propria || ev.superouId) &&
        animarEntradaAdversario(view, state.seq, null, propria);
      if (!entrou && ev.superouId === ui.myId && ev.estouradas &&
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
      /* v59: adversário passou e a formação vencedora é minha —
         ela voa do centro pra trás/fora da minha Panela (prévia
         preview-fora-panela aprovada). Captura os clones AGORA,
         com a mesa antiga ainda na tela (anunciar roda antes do
         render); os clones moram no body, então o redesenho não
         apaga nem reinicia o voo. */
      if (ev.donoId === ui.myId) animarFormacaoPraFora();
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
  /* Entrada/descida da disputa (v92/v93/v100, prévias
     preview-sobrepor-mesa, preview-vencer-atras-sai-meio e
     preview-vencida-desce-meio-evolui aprovadas): a formação
     do adversário chega pela esquerda e pousa sobreposta à
     que estava na mesa — cobrindo um pouco mais da metade
     de baixo dela, sem cobrir o nome, inclinada pra esquerda
     em leque de 11 graus; vencendo quem está na tela, as
     dele já nascem nessa pose de cobertura. Depois de um
     tempo mínimo, as superadas descem por trás das
     vencedoras até o meio da tela (uma atrás da outra, no
     mesmo tamanho das cartas da mesa — clones com
     offsetWidth/offsetHeight reais) e evoluem ali,
     param ali e giram/viram a face com o Evoluiu/Estourou
     de cada uma no topo, sem desaparecer (v104, prévia
     preview-evolui-girando aprovada): depois
     de evoluir, a mesma carta desce e se junta à mão do
     dono — a real fica escondida (aguardando-volta) até o
     pouso, a mão abre espaço e nada duplica; sendo do
     adversário, vai embora pela direita. As vencedoras
     sobem pra vaga do centro enquanto ela desce. Clones fixos no body:
     redesenho não apaga nem reinicia; a formação real fica
     escondida (classe 'entrando') até o pouso final, sem
     duplicar. Movimento reduzido: sem animação, evolução
     imediata como antes. */
  function limparEntradaAdversario() {
    ui.entradaTimers.forEach(clearTimeout);
    ui.entradaTimers = [];
    ui.entradaSeq = -1;
    document.querySelectorAll(
      '.carta-entrando, .carta-superada')
      .forEach(function (e) { e.remove(); });
    document.querySelectorAll('.centro-cartas.entrando')
      .forEach(function (e) { e.classList.remove('entrando'); });
    ui.voltandoUids = {};
    document.querySelectorAll('.carta.aguardando-volta')
      .forEach(function (e) {
        e.classList.remove('aguardando-volta');
      });
  }
  function animarEntradaAdversario(view, seq, aoPousar, propria) {
    if (!view || !view.active || !view.lastEvent) return false;
    if (propria && !view.lastEvent.superouId) return false;
    if (window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return false;
    }
    /* redesenho adiado no meio de um arrasto: sem animação,
       a evolução sai imediata e nada duplica na mesa */
    if (typeof arrasto !== 'undefined' &&
        (arrasto || arrastoEv || arrastoEsc || arrastoFora)) {
      return false;
    }
    limparEntradaAdversario();
    ui.entradaSeq = seq;
    /* v101: vencidas são de quem foi superado. Sendo minhas,
       elas voltam pra minha mão já evoluídas no estado novo:
       escondo as reais ANTES do redesenho (a mão já nasce
       com a vaga vazia, sem outra igual lá) e guardo onde
       as outras estavam pra mão abrir espaço deslizando */
    var evEntrada = view.lastEvent || {};
    var minhasVencidas = !!evEntrada.superouId &&
      evEntrada.superouId === view.youId;
    /* v104: estouradas em todas as telas — no meio, cada
       carta gira/vira com o seu Evoluiu/Estourou, jogando
       ou esperando (prévia preview-evolui-girando) */
    var estouradasEntrada = evEntrada.estouradas || [];
    var maoAntes = {};
    if (minhasVencidas) {
      estouradasEntrada.forEach(function (e) {
        ui.voltandoUids[e.uid] = true;
      });
      Array.prototype.forEach.call(
        document.querySelectorAll('.mao-leque .carta.na-mao'),
        function (c) {
          maoAntes[c.getAttribute('data-uid')] =
            c.getBoundingClientRect();
        });
    }
    /* clone no tamanho real da carta da mesa: offsetWidth/
       offsetHeight, não o retângulo girado (maior) — nada
       encolhe nem cresce durante a animação */
    function cloneMesa(c, classe, z) {
      var r = c.getBoundingClientRect();
      var larg = c.offsetWidth || r.width;
      var alt = c.offsetHeight || r.height;
      var cl = c.cloneNode(true);
      removerSeloVale(cl);
      cl.classList.remove('na-mesa');
      cl.classList.add(classe);
      cl.removeAttribute('data-uid');
      cl.setAttribute('aria-hidden', 'true');
      cl.style.position = 'fixed';
      cl.style.margin = '0';
      cl.style.left = (r.left + r.width / 2 - larg / 2) + 'px';
      cl.style.top = (r.top + r.height / 2 - alt / 2) + 'px';
      cl.style.width = larg + 'px';
      cl.style.height = alt + 'px';
      cl.style.zIndex = z;
      /* v99: nasce invisível e só acende já na pose inicial
         (fora da tela, à esquerda, ou sobre a mesa) — nunca
         pisca na vaga final antes de a animação começar */
      cl.style.opacity = '0';
      document.body.appendChild(cl);
      return { cl: cl, r: r, larg: larg, alt: alt };
    }
    /* formação anterior ainda desenhada (antes do redesenho):
       clones dela ficam atrás, na mesa, pra nova cobrir */
    var poseAntigas = poseSobreposicao(
      document.querySelectorAll('.centro-cartas .carta').length,
      false);
    var antigas = Array.prototype.map.call(
      document.querySelectorAll('.centro-cartas .carta'),
      function (c, i, todas) {
        var o = cloneMesa(c, 'carta-superada', 54 + i);
        o.uid = c.getAttribute('data-uid');
        o.giro = poseAntigas.angulos[i];
        /* v96: o clone nasce centrado no retângulo já
           desenhado (que já traz o dy/giro da mesa) — a pose
           é só o deslocamento a partir daí, sem reaplicar o
           dy (era salto pra baixo). Atrás deslocada pra
           direita, como nas fotos: vencendo eu ela já estava
           assim (com-frente); vindo do adversário, ela anda
           pra direita deslizando, enquanto a nova entra */
        o.dx = propria ? 0 : o.larg * 0.22;
        o.poseInicial = 'translate(0px,0px) rotate(' +
          o.giro + 'deg)';
        o.pose = 'translate(' + o.dx + 'px,0px) rotate(' +
          o.giro + 'deg)';
        o.cl.style.transform = o.poseInicial;
        o.cl.style.opacity = '';
        if (o.dx && o.cl.animate) {
          o.cl.animate([
            { transform: o.poseInicial },
            { transform: o.pose }
          ], { duration: 650,
            easing: 'cubic-bezier(.2,.8,.25,1)',
            fill: 'forwards' });
        } else {
          o.cl.style.transform = o.pose;
        }
        return o;
      });
    /* v96: vencendo eu, as escolhidas ainda estão desenhadas
       na frente — guarda o centro de cada uma pra nova
       deslizar de lá até a cobertura, sem nascer em outro
       lugar. Sem frente desenhada (replay da sala teste),
       ela entra pela esquerda como na tela do adversário */
    var frenteRects = propria
      ? Array.prototype.map.call(
          document.querySelectorAll(
            '.escolhidas .carta.escolhida'),
          function (c) { return c.getBoundingClientRect(); })
      : [];
    var entraEsquerda = !propria || !frenteRects.length;
    var dy = antigas.length ? antigas[0].alt * 0.35 : 0;
    /* frente deslocada pra esquerda: centro dela a -36/118 da
       largura do centro da tela na prévia; vencendo eu, as
       escolhidas já estavam lá (JOGAR ao lado desloca) */
    var dx = antigas.length
      ? -antigas[0].larg * (propria ? 0.40 : 0.36) : 0;
    /* tempo mínimo cobrindo antes de as superadas saírem:
       a própria já estava na frente (prévia: 650ms); a do
       adversário entra e pousa (v92: ~1,1s no total) */
    var espera = entraEsquerda ? 1100 : 650;
    /* v104: desce ao meio (900ms, uma atrás da outra),
       para ali e gira/vira a face como antes (900ms) com
       o Evoluiu/Estourou no topo de cada carta, troca pro
       nível novo no meio do giro, segura 450ms e só então
       desce de novo (900ms): pra vaga na mão do dono, que
       abre espaço, ou vai embora pela direita (v115) */
    var voltaTotal = antigas.length
      ? 3150 + 90 * (antigas.length - 1) : 0;
    var desceu = false;
    function descerSuperadas() {
      if (desceu) return;
      desceu = true;
      var meio = (antigas.length - 1) / 2;
      antigas.forEach(function (o, i) {
        /* centro da tela, formações de 2/3 abertas no passo
           da mesa pra não se tamparem no meio */
        var dxMeio = window.innerWidth / 2 +
          (i - meio) * o.larg * 0.54 -
          (o.r.left + o.r.width / 2);
        var dyMeio = window.innerHeight / 2 -
          (o.r.top + o.r.height / 2);
        o.meio = 'translate(' + dxMeio + 'px,' + dyMeio +
          'px) rotate(0deg)';
        o.dxMeio = dxMeio;
        o.dyMeio = dyMeio;
        if (o.cl.animate) {
          o.cl.animate([
            { transform: o.pose, opacity: 1 },
            { transform: o.meio, opacity: 1 }
          ], { duration: 900, delay: i * 90,
            easing: 'cubic-bezier(.25,.8,.25,1)',
            fill: 'forwards' });
        } else {
          o.cl.style.transform = o.meio;
        }
        var est = estouradasEntrada.filter(function (e) {
          return e.uid === o.uid;
        })[0];
        if (!est) return;
        /* parou no meio: sobe pra frente das vencedoras,
           ganha o rótulo dela e gira/vira como antes —
           N2 vira a face, os outros giram 360 graus */
        ui.entradaTimers.push(setTimeout(function () {
          if (ui.entradaSeq !== seq) return;
          o.cl.style.zIndex = 70 + i;
          o.cl.style.transformOrigin = '50% 50%';
          var rotulo = rotuloEstouro(est);
          var selo = document.createElement('div');
          selo.className = 'estouro-rotulo superada-rotulo' +
            (rotulo === 'Estourou' ? ' estourou' : '');
          selo.textContent = rotulo;
          o.cl.appendChild(selo);
          if (selo.animate) {
            selo.animate([
              { opacity: 0,
                transform: 'translateX(-50%) rotate(-4deg) ' +
                  'scale(.6)' },
              { opacity: 1,
                transform: 'translateX(-50%) rotate(-4deg) ' +
                  'scale(1.12)', offset: 0.6 },
              { opacity: 1,
                transform: 'translateX(-50%) rotate(-4deg) ' +
                  'scale(1)' }
            ], { duration: 320, easing: 'ease-out',
              fill: 'forwards' });
          } else {
            selo.style.opacity = '1';
          }
          if (o.cl.animate) {
            var baseMeio = 'translate(' + dxMeio + 'px,' +
              dyMeio + 'px)';
            o.cl.animate(est.de === 2 ? [
              { transform: baseMeio + ' rotateY(0deg) scale(1)' },
              { transform: baseMeio +
                  ' rotateY(90deg) scale(1.1)', offset: 0.5 },
              { transform: baseMeio + ' rotateY(0deg) scale(1)' }
            ] : [
              { transform: baseMeio + ' rotate(0deg) scale(1)' },
              { transform: baseMeio +
                  ' rotate(180deg) scale(1.12)', offset: 0.45 },
              { transform: baseMeio + ' rotate(360deg) scale(1)' }
            ], { duration: 900, easing: 'ease-in-out',
              fill: 'forwards' });
          }
        }, 900 + i * 90));
        /* no meio do giro, a carta vira o nível novo — a
           mesma carta, já evoluída, é que desce pra mão */
        if (est.para !== est.de) {
          ui.entradaTimers.push(setTimeout(function () {
            if (ui.entradaSeq !== seq) return;
            var tmp = document.createElement('div');
            tmp.innerHTML = cartaHtml(
              { uid: est.uid, deck: est.deck, idx: est.idx,
                nivel: est.para }, { classe: 'carta-superada' });
            if (tmp.firstChild) {
              var selo = o.cl.querySelector('.superada-rotulo');
              o.cl.innerHTML = tmp.firstChild.innerHTML;
              if (selo) o.cl.appendChild(selo);
              o.cl.setAttribute('aria-label',
                cartaRotulo({ uid: est.uid, deck: est.deck,
                  idx: est.idx, nivel: est.para }));
            }
          }, 1350 + i * 90));
        }
      });
    }
    /* segunda descida: da evolução no meio pra vaga na mão
       do dono (mesma carta, encaixando no tamanho/ângulo do
       leque; a real só aparece no pouso, quando o clone sai
       sem desaparecer) ou saindo pela direita da tela */
    function voltarSuperadas() {
      antigas.forEach(function (o, i) {
        o.cl.style.transformOrigin = '50% 88%';
        var seloVolta = o.cl.querySelector('.superada-rotulo');
        if (seloVolta && seloVolta.animate) {
          seloVolta.animate([{ opacity: 1 }, { opacity: 0 }],
            { duration: 300, delay: i * 90, fill: 'forwards' });
        }
        var real = minhasVencidas
          ? document.querySelector(
              '.mao-leque .carta.na-mao[data-uid="' + o.uid + '"]')
          : null;
        var destino;
        if (real) {
          var rr = real.getBoundingClientRect();
          var escala = (real.offsetWidth || rr.width) / o.larg;
          var mAng = /rotate\((-?[\d.]+)deg\)/
            .exec(real.style.transform || '');
          var ang = mAng ? parseFloat(mAng[1]) : 0;
          /* origem do clone é 50% 88%: compensa pra o centro
             pousar exatamente no centro da vaga do leque */
          var rad = ang * Math.PI / 180;
          var oy = o.alt * 0.38;
          var tx = (rr.left + rr.width / 2) -
            (o.r.left + o.r.width / 2) +
            Math.sin(rad) * escala * oy;
          var ty = (rr.top + rr.height / 2) -
            (o.r.top + o.r.height / 2) - oy +
            Math.cos(rad) * escala * oy;
          destino = 'translate(' + tx + 'px,' + ty +
            'px) rotate(' + ang + 'deg) scale(' + escala + ')';
        } else {
          /* v115 (prévia preview-superada-sai-direita
             aprovada): a do adversário, depois de parar e
             girar no meio, vai embora pela direita */
          destino = 'translate(' +
            (o.dxMeio + window.innerWidth / 2 + o.larg) +
            'px,' + (o.dyMeio + 10) + 'px) rotate(14deg)';
        }
        if (o.cl.animate) {
          o.cl.animate([
            { transform: o.meio + ' scale(1)', opacity: 1 },
            { transform: destino, opacity: 1 }
          ], { duration: 900, delay: i * 90,
            easing: 'cubic-bezier(.25,.8,.25,1)',
            fill: 'forwards' });
        } else {
          o.cl.style.transform = destino;
        }
        if (real) {
          ui.entradaTimers.push(setTimeout(function () {
            if (ui.entradaSeq !== seq) return;
            delete ui.voltandoUids[o.uid];
            var el = document.querySelector(
              '.mao-leque .carta.na-mao[data-uid="' + o.uid + '"]');
            if (el) el.classList.remove('aguardando-volta');
            o.cl.remove();
          }, 900 + i * 90));
        }
      });
    }
    /* a nova nasce dos clones da formação já redesenhada
       (tamanho/leque reais), escondida atrás da classe */
    requestAnimationFrame(function () {
      if (ui.entradaSeq !== seq) return;
      var reais = document.querySelectorAll('.centro-cartas .carta');
      if (!reais.length) {
        limparEntradaAdversario();
        if (aoPousar) aoPousar();
        return;
      }
      /* v101: a mão abre espaço deslizando — as que já
         estavam partem de onde estavam e chegam na vaga
         nova um pouco antes de a evoluída descer pra mão */
      if (minhasVencidas && antigas.length) {
        Array.prototype.forEach.call(
          document.querySelectorAll('.mao-leque .carta.na-mao'),
          function (c) {
            var uid = c.getAttribute('data-uid');
            var antes = maoAntes[uid];
            if (!antes || ui.voltandoUids[uid] || !c.animate) {
              return;
            }
            var agora = c.getBoundingClientRect();
            var ddx = (antes.left + antes.width / 2) -
              (agora.left + agora.width / 2);
            var ddy = (antes.top + antes.height / 2) -
              (agora.top + agora.height / 2);
            if (!ddx && !ddy) return;
            var pose = c.style.transform;
            c.animate([
              { transform: 'translate(' + ddx + 'px,' + ddy +
                  'px) ' + pose },
              { transform: pose }
            ], { duration: 700, delay: espera + 2050,
              easing: 'cubic-bezier(.25,.8,.25,1)',
              fill: 'backwards' });
          });
      }
      var poseNovasFrente = poseSobreposicao(reais.length, true);
      var poseNovasMesa = poseSobreposicao(reais.length, false);
      var novas = Array.prototype.map.call(reais,
        function (c, i, todas) {
          var o = cloneMesa(c, 'carta-entrando', 58 + i);
          o.giro = poseNovasMesa.angulos[i];
          /* pose de cobertura das fotos: frente inclinada pra
             esquerda (-11, 0, +11), topos subindo pra direita,
             borda de cima cruzando as de trás a 35% da altura.
             v96: dy relativo ao centro já desenhado da carta
             real (que já traz o dy da mesa), sem reaplicar */
          o.giroCobre = antigas.length
            ? poseNovasFrente.angulos[i] : o.giro;
          var dyCobre = antigas.length
            ? dy + o.alt * (poseNovasFrente.dys[i] -
                poseNovasMesa.dys[i]) / 100
            : 0;
          o.cobertura = 'translate(' + dx + 'px,' + dyCobre +
            'px) rotate(' + o.giroCobre + 'deg)';
          if (entraEsquerda) {
            o.inicio = 'translate(' + (-(o.r.right + 48)) +
              'px,' + dyCobre + 'px) rotate(' +
              o.giroCobre + 'deg)';
          } else if (frenteRects[i]) {
            var fr = frenteRects[i];
            o.inicio = 'translate(' +
              (fr.left + fr.width / 2 -
                (o.r.left + o.r.width / 2)) + 'px,' +
              (fr.top + fr.height / 2 -
                (o.r.top + o.r.height / 2)) + 'px) rotate(' +
              o.giroCobre + 'deg)';
          } else {
            o.inicio = o.cobertura;
          }
          o.cl.style.transform = o.inicio;
          o.cl.style.opacity = '';
          return o;
        });
      /* v96: desliza até a cobertura vindo de onde estava —
         da frente (vencendo eu) ou de fora, pela esquerda,
         no meio da tela entre a mesa e a mão; nada nasce
         já em outro lugar */
      requestAnimationFrame(function () {
        if (ui.entradaSeq !== seq) return;
        novas.forEach(function (o) {
          if (o.inicio === o.cobertura) return;
          if (o.cl.animate) {
            o.cl.animate([
              { transform: o.inicio },
              { transform: o.cobertura }
            ], { duration: entraEsquerda ? 650 : 450,
              easing: 'cubic-bezier(.2,.8,.25,1)',
              fill: 'forwards' });
          } else {
            o.cl.style.transform = o.cobertura;
          }
        });
      });
      /* tempo mínimo sobreposta: as superadas descem por
         trás da vencedora até o meio e evoluem ali */
      ui.entradaTimers.push(setTimeout(function () {
        if (ui.entradaSeq !== seq) return;
        descerSuperadas();
      }, espera));
      /* girou/evoluiu no meio: a mesma carta desce pra mão
         do dono (ou sai pela direita) */
      ui.entradaTimers.push(setTimeout(function () {
        if (ui.entradaSeq !== seq) return;
        voltarSuperadas();
      }, espera + (antigas.length ? 2250 : 0)));
      /* vencedoras sobem ao centro enquanto ela desce */
      ui.entradaTimers.push(setTimeout(function () {
        if (ui.entradaSeq !== seq) return;
        if (aoPousar) aoPousar();
        novas.forEach(function (o) {
          var destino = 'translate(0px,0px) rotate(' +
            o.giro + 'deg)';
          if (o.cl.animate) {
            o.cl.animate([
              { transform: o.cobertura },
              { transform: destino }
            ], { duration: 450,
              easing: 'cubic-bezier(.3,.7,.25,1)',
              fill: 'forwards' });
          } else {
            o.cl.style.transform = destino;
          }
        });
      }, espera + (antigas.length ? 2250 : 0)));
      ui.entradaTimers.push(setTimeout(function () {
        if (ui.entradaSeq === seq) limparEntradaAdversario();
      }, espera + (antigas.length ? voltaTotal + 100 : 500)));
    });
    return true;
  }
  /* Voo da formação vencedora pra fora da Panela (v59;
     v105/v107, prévias preview-fora-encaixe-fluido e
     preview-fora-atras-panela aprovadas): descida reta e
     fluida, um movimento só, atrás da carta da Panela
     desde o primeiro encostar, já mirando
     a vaga exata atrás da Panela — tamanho, passo fechado
     e giro finais chegam junto com a descida, sem ajuste
     depois de pousar. A real fica escondida na vaga até o
     pouso e aparece no mesmo quadro em que o clone sai;
     as que já estavam fora abrem espaço deslizando pra
     pose nova. Clones fixos no body (z-index abaixo da
     Panela): redesenho da mesa não apaga nem reinicia.
     Só na tela do dono da formação — na de quem passou, a
     Panela mostrada é a dele, não a do dono. Movimento
     reduzido: sem voo, as cartas já aparecem fora. */
  function animarFormacaoPraFora() {
    if (window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    var cartas = document.querySelectorAll('.centro-cartas .carta');
    if (!cartas.length) return;
    ui.vooForaTimers.forEach(clearTimeout);
    ui.vooForaTimers = [];
    document.querySelectorAll('.carta-voadora-fora')
      .forEach(function (e) { e.remove(); });
    document.querySelectorAll('.fora-leque .carta.fora-atras')
      .forEach(function (e) { e.style.visibility = ''; });
    var n = cartas.length;
    var poseCentro = poseSobreposicao(n, false);
    var clones = Array.prototype.map.call(cartas, function (c, i) {
      var r = c.getBoundingClientRect();
      var larg = c.offsetWidth || r.width;
      var alt = c.offsetHeight || r.height;
      var cl = c.cloneNode(true);
      removerSeloVale(cl);
      cl.classList.remove('na-mesa');
      cl.classList.add('carta-voadora-fora');
      var uid = c.getAttribute('data-uid');
      cl.removeAttribute('data-uid');
      cl.setAttribute('aria-hidden', 'true');
      cl.style.position = 'fixed';
      cl.style.margin = '0';
      cl.style.left = (r.left + r.width / 2 - larg / 2) + 'px';
      cl.style.top = (r.top + r.height / 2 - alt / 2) + 'px';
      cl.style.width = larg + 'px';
      cl.style.height = alt + 'px';
      cl.style.transform = 'rotate(' + poseCentro.angulos[i] +
        'deg)';
      /* v107: o z-index inline da mesa (10+j) vinha no clone
         e passava na frente da Panela (z 10) — fixa acima da
         mão (até 32) e abaixo da Panela erguida no voo (34) */
      cl.style.zIndex = '33';
      document.body.appendChild(cl);
      return { cl: cl, uid: uid, i: i, larg: larg, alt: alt,
        cx: r.left + r.width / 2, cy: r.top + r.height / 2,
        giro: poseCentro.angulos[i] };
    });
    /* espera o render da mesa nova (Panela e vagas de fora
       no lugar) e voa direto pra vaga de cada uma */
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        var zona = document.querySelector('.panela-zona');
        var reais = Array.prototype.slice.call(
          document.querySelectorAll(
            '.fora-leque .carta.fora-atras'));
        if (!zona || !reais.length) {
          clones.forEach(function (o) { o.cl.remove(); });
          return;
        }
        var zonaRect = zona.getBoundingClientRect();
        zona.classList.add('recebendo-fora');
        var chegando = {};
        clones.forEach(function (o) { chegando[o.uid] = true; });
        var total = reais.length;
        function poseFora(idx, tot) {
          var d = idx - (tot - 1) / 2;
          var passo = tot > 1 ? Math.min(12, 64 / (tot - 1)) : 0;
          return { d: d, x: d * passo, y: d * d * 2,
            giro: d * 5 };
        }
        /* as que já estavam fora abrem espaço deslizando da
           pose antiga pra nova, no mesmo tempo da descida */
        var antigasFora = reais.filter(function (e) {
          return !chegando[e.getAttribute('data-uid')];
        });
        antigasFora.forEach(function (e, j) {
          var idxNovo = reais.indexOf(e);
          var pa = poseFora(j, antigasFora.length);
          var pn = poseFora(idxNovo, total);
          if ((pa.x === pn.x && pa.y === pn.y &&
              pa.giro === pn.giro) || !e.animate) return;
          e.animate([
            { left: 'calc(50% + ' + pa.x + 'px)',
              transform: 'translateX(-50%) translateY(' + pa.y +
                'px) rotate(' + pa.giro + 'deg)' },
            { left: 'calc(50% + ' + pn.x + 'px)',
              transform: 'translateX(-50%) translateY(' + pn.y +
                'px) rotate(' + pn.giro + 'deg)' }
          ], { duration: 1150,
            easing: 'cubic-bezier(.3,.7,.25,1)',
            fill: 'forwards' });
        });
        clones.forEach(function (o) {
          var real = reais.filter(function (e) {
            return e.getAttribute('data-uid') === o.uid;
          })[0];
          if (!real) { o.cl.remove(); return; }
          var idx = reais.indexOf(real);
          var p = poseFora(idx, total);
          /* vaga exata: origem (50% 78%) da real já na pose
             final; o clone pousa com a origem no mesmo ponto,
             mesmo tamanho e mesmo giro — sem salto */
          real.style.visibility = 'hidden';
          var largFora = real.offsetWidth;
          var altFora = real.offsetHeight;
          var origemX = zonaRect.left + real.offsetLeft;
          var origemY = zonaRect.top + real.offsetTop + p.y +
            altFora * 0.78;
          var dx = origemX - o.cx;
          var dy = origemY - (o.cy + o.alt * 0.28);
          var escala = largFora / o.larg;
          if (o.cl.animate) {
            o.cl.animate([
              { transform: 'translate(0,0) rotate(' + o.giro +
                  'deg) scale(1)', opacity: 1 },
              { transform: 'translate(' + dx + 'px,' + dy +
                  'px) rotate(' + p.giro + 'deg) scale(' +
                  escala + ')', opacity: 1 }
            ], { duration: 1150, delay: o.i * 140,
              easing: 'cubic-bezier(.3,.7,.25,1)',
              fill: 'forwards' });
          } else {
            o.cl.style.transform = 'translate(' + dx + 'px,' +
              dy + 'px) rotate(' + p.giro + 'deg) scale(' +
              escala + ')';
          }
          ui.vooForaTimers.push(setTimeout(function () {
            real.style.visibility = '';
            o.cl.remove();
            if (o.i === clones.length - 1) {
              zona.classList.remove('recebendo-fora');
            }
          }, 1150 + o.i * 140));
        });
      });
    });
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
     virar curinga é "Evoluiu"; virou curinga (chegou ao Nível 4)
     ou já era curinga e estourou de novo é "Estourou". */
  function rotuloEstouro(e) {
    return e && (e.para === 4 || e.saiu) ? 'Estourou' : 'Evoluiu';
  }
  /* Animação de estouro: a carta gira (N1→N2, N3→N4, N4→N4) ou
     vira a face (N2→N3); curinga volta pra dentro. Mostra a carta no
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
      }).join('') + '</div>';
    /* v106: sem frase explicativa do curinga — o rótulo
       Evoluiu/Estourou na carta basta (pedido dele) */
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
     com as estrelas próximas do nome. O nome sai na cor que o
     jogador escolheu (variante legível no fundo escuro da cena,
     como no resto do jogo — v62). Sem legendas nem títulos.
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
  function mostrarVencedor(nome, corId, seq) {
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
      '<span class="vencedor-nome-jogador" style="color:' +
      playerColorInfo(corId).texto + '">' + esc(nome) + '</span>' +
      '<span class="vencedor-venceu">venceu a partida!</span>' +
      '</h2></div>' +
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
          controller.retryTimer = setTimeout(function () {
            controller.retryTimer = null;
            attemptPos = 0; attempt();
          }, 6000);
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
        controller.connected = false;
        setRelayStatus('reconectando');
      });
      client.on('offline', function () {
        controller.connected = false;
        if (!controller.closedByUs) setRelayStatus('reconectando');
      });
      client.on('close', function () {
        controller.connected = false;
        if (!controller.everConnected) failover();
        else if (!controller.closedByUs) setRelayStatus('reconectando');
      });
      client.on('error', function () {
        if (!controller.everConnected) failover();
        else if (!controller.closedByUs) {
          controller.connected = false;
          setRelayStatus('reconectando');
        }
      });
      client.on('message', function (topic, payload) {
        callbacks.onMessage(topic, payload.toString());
      });
    }
    /* v80: voltar pra tela / internet voltou — cutuca a conexão
       agora em vez de esperar o próximo ciclo. Sem force, só se
       estiver caída; com force (socket meio-aberto: diz conectado
       mas nada chega), derruba e reconecta uma vez. */
    controller.reconectarAgora = function (force) {
      if (controller.closedByUs) return false;
      if (controller.retryTimer) {
        clearTimeout(controller.retryTimer);
        controller.retryTimer = null;
        attemptPos = 0;
        attempt();
        return true;
      }
      if (!controller.client || !controller.everConnected) {
        return false; /* primeira conexão: failover já está andando */
      }
      if (controller.connected && !force) return false;
      controller.connected = false;
      setRelayStatus('reconectando');
      try { controller.client.reconnect(); } catch (e) { /* retry */ }
      return true;
    };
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
      relay.ultimaMensagemEm = Date.now();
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
    (ui.relay.retornoTimers || []).forEach(clearTimeout);
    ui.relay.retornoTimers = [];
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
      joining: null, presenceSig: '', incompatibleToastAt: 0,
      ultimaMensagemEm: 0, retornoEm: 0, retornoTimers: [],
      retornoForcou: false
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
        relay.ultimaMensagemEm = Date.now();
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
  /* ---------- reconexão ao retornar (v80, regra permanente) ----
   * Minimizar, bloquear a tela, trocar de aba, perder a conexão
   * ou reabrir a página: ao voltar, reconecta sozinho, pede o
   * estado oficial (snapshot de maior seq dos pares — sem
   * servidor, o oficial é o snapshot/sequência mais alta),
   * restaura interface/cartas/pontuação/vez/cronômetros e
   * continua, sem recarregar na mão e sem duplicar (seq+ator,
   * duplicados ignorados no peer e no envelope). Enquanto a
   * conexão estiver instável, repete o pedido em rajada curta;
   * o heartbeat de presença (5s) e a reconexão MQTT (3s) seguem
   * como já eram. */
  function pedirSincronizacaoRetorno(relay) {
    if (!relay || ui.relay !== relay || !ui.peer) return;
    if (relay.mqtt && !relay.mqtt.connected) {
      relay.mqtt.reconectarAgora(false);
    }
    if (ui.peer.joined || relay.joining) {
      ui.peer.announcePresence();
      ui.peer.askPresence();
      ui.peer.requestSync(true);
    }
    publishRoomCode(relay);
  }
  function sincronizarAoRetornar() {
    var relay = ui.relay;
    agendarConferenciaTela();
    if (ui.role) requestWakeLock();
    republicarCodigoComFrequencia(relay, 30000);
    verificarAtualizacao(false);
    if (!relay || !ui.peer) return;
    /* entrando na sala e a tela apagou: o prazo de entrada recomeça
       ao voltar, em vez de desistir por tempo fora da tela */
    if (relay.joining) relay.joining.since = Date.now();
    /* restaura a tela com o que já tem (vez, cartas, placar e os
       cronômetros por relógio — piscadas/insuperável/declarar
       recalculam pela hora, não pelo timer pausado) */
    refreshView();
    if (ui.role && ui.view) render();
    if (ui.view && ativaInsuperavel(ui.view) &&
        !apresentandoInsuperavel(ui.view)) {
      terminarApresentacaoInsuperavel();
    }
    if (ui.declararMexeu && ui.declararAtualUid && !ui.declararTimer) {
      agendarConfirmarDeclaracao();
    }
    var agora = Date.now();
    /* visibility+pageshow+focus disparam juntos: uma rajada só */
    if (agora - (relay.retornoEm || 0) < 1200) return;
    relay.retornoEm = agora;
    relay.retornoForcou = false;
    (relay.retornoTimers || []).forEach(clearTimeout);
    relay.retornoTimers = [];
    pedirSincronizacaoRetorno(relay);
    [2000, 5000, 10000, 20000].forEach(function (ms) {
      relay.retornoTimers.push(setTimeout(function () {
        if (ui.relay !== relay || document.hidden) return;
        if (typeof navigator !== 'undefined' &&
            navigator.onLine === false) return;
        /* socket meio-aberto: diz conectado, mas nada chegou desde
           o retorno e há outro jogador na sala — força uma
           reconexão; o onConnect pede o snapshot de novo */
        if (ms >= 10000 && !relay.retornoForcou && relay.mqtt &&
            relay.mqtt.connected &&
            relay.ultimaMensagemEm < relay.retornoEm &&
            ui.peer && ui.peer.state &&
            ui.peer.state.players.length > 1) {
          relay.retornoForcou = true;
          relay.mqtt.reconectarAgora(true);
          return;
        }
        pedirSincronizacaoRetorno(relay);
      }, ms));
    });
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' || !document.hidden) {
      sincronizarAoRetornar();
    } else {
      persistGame(); /* guarda estado+seleção antes de apagar */
    }
  });
  window.addEventListener('pageshow', sincronizarAoRetornar);
  window.addEventListener('focus', sincronizarAoRetornar);
  window.addEventListener('online', sincronizarAoRetornar);
  window.addEventListener('offline', function () {
    persistGame();
    if (ui.relay) setRelayStatus('reconectando');
  });
  window.addEventListener('pagehide', function () { persistGame(); });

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
    ui.retomandoSalva = true;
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
        /* seleção de antes de fechar volta junto; carta que não
           estiver mais dentro cai na restauração da visão */
        ui.selecionadas = Array.isArray(saved.selecionadas)
          ? saved.selecionadas.filter(function (sel) {
              return sel && sel.uid;
            }).slice(0, 3).map(function (sel) {
              return { uid: sel.uid, declared: sel.declared,
                frente: !!sel.frente };
            }) : [];
        ui.declararConfirmadas =
          saved.declararConfirmadas &&
          typeof saved.declararConfirmadas === 'object'
            ? saved.declararConfirmadas : {};
        ui.declararAtualUid = saved.declararAtualUid || null;
        connectRelay(relay);
        persistGame();
        requestWakeLock();
        refreshView();
        render();
        ui.retomandoSalva = false;
        toast('Partida restaurada. Sincronizando com quem estiver ' +
          'na sala…');
        /* sala antiga com o código XXX (reservado ao teste desde
           a v83): sorteia um código de verdade pra ela */
        if (ehCodigoTeste(saved.roomCode)) gerarNovoCodigo();
      }).catch(function () {
        ui.retomandoSalva = false;
        setRelayStatus('falhou');
      });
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
          if (document.hidden) {
            relay.joining.since = Date.now();
            return; /* tela apagada não conta pro prazo de entrada */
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
    if (ehCodigoTeste(rawCode)) {
      abrirConfigTeste(); /* XXX: sala de teste local (v83) */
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
        abrirPopupEntrar(); /* código preservado (v81) */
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

  /* ---------- Como jogar: duas abas (v56, prévia aprovada) ----
     "Regras do jogo" e "Como mexer na tela" na mesma janela;
     a aba ativa acende como pipoca dourada. O mexer é gráfico,
     no espírito do Sea Salt: cada passo tem painel de desenho
     grande com a mesa de verdade (cartas reais de cards-data.js,
     leque, botões desenhados) e título + tópicos curtos. */
  function telaCartaHtml(idx, face, classe) {
    var dados = cartasImg();
    var src = null;
    if (dados) {
      src = (face === 'panelaSem' || face === 'panelaCom')
        ? dados[face]
        : (dados.deck && dados.deck[idx] ? dados.deck[idx][face] : null);
    }
    return src
      ? '<img class="tela-carta' + (classe ? ' ' + classe : '') +
        '" src="' + src + '" alt="" draggable="false">'
      : '<span class="tela-carta tela-carta-sem-img' +
        (classe ? ' ' + classe : '') + '" aria-hidden="true">?</span>';
  }
  function telaSetaCimaHtml() {
    return '<span class="tela-seta cima" aria-hidden="true">' +
      '<svg viewBox="0 0 30 52"><path d="M8 48 Q 4 24 17 8 ' +
      'M9 15 L18 5 L25 16" fill="none" stroke="currentColor" ' +
      'stroke-width="4" stroke-linecap="round" ' +
      'stroke-linejoin="round"/></svg></span>';
  }
  function comoMexerHtml() {
    function passo(desenho, titulo, itens) {
      return '<div class="tela-passo"><div class="tela-desenho" ' +
        'aria-hidden="true">' + desenho + '</div>' +
        '<div class="tela-texto"><h3>' + titulo + '</h3><ul>' +
        itens.map(function (item) {
          return '<li>' + item + '</li>';
        }).join('') + '</ul></div></div>';
    }
    return passo(
      '<span class="tela-codigo">KXP</span><span class="tela-qr"></span>',
      'Entrar na sala',
      ['Preencha <strong>Seu nome</strong> e escolha sua cor na bolinha.',
       '<strong>Criar uma sala</strong> mostra o código e o QR Code ' +
         'do convite; a pipoca da <strong>Escalada</strong> dentro ' +
         'do botão liga/desliga a opção.',
       '<strong>Entrar numa sala</strong> abre uma janelinha: ' +
         'digite o código de 3 letras ou leia o QR Code.',
       'Começa com número par de pessoas (2, 4, 6...).',
       'Embaixo, <strong>Ver o vídeo</strong> abre o vídeo de ' +
         'como jogar: as setas das laterais trocam de capítulo ' +
         'e dois toques numa metade voltam ou avançam 10 ' +
         'segundos.']) +
    passo(
      '<span class="tela-leque">' +
        telaCartaHtml(4, 'frente', 'c1 girada') +
        telaCartaHtml(5, 'frente', 'c2 girada') +
        telaCartaHtml(11, 'frente', 'c3 girada') +
        telaCartaHtml(14, 'frente', 'c4 girada') +
        telaCartaHtml(15, 'frente', 'c5 girada') + '</span>' +
        telaCartaHtml(0, 'panelaSem', ''),
      'Sua mão em leque',
      ['As cartas de <strong>dentro</strong> da Panela ficam em ' +
         'leque, inteiras — dá pra ver os dois lados.',
       'A carta <strong>Panela</strong> fica embaixo, separando ' +
         'dentro e fora.',
       'Ninguém vê quantas cartas você tem.']) +
    passo(
      '<span class="tela-flutuando">' +
        telaCartaHtml(15, 'frente', 'girada') + '</span>' +
        '<span class="tela-toque" aria-hidden="true">' +
        '<svg viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" ' +
        'fill="none" stroke="currentColor" stroke-width="3"/>' +
        '<circle cx="20" cy="20" r="5" fill="currentColor"/>' +
        '</svg></span>',
      'Tocar numa carta',
      ['Toque numa carta do leque pra <strong>selecionar</strong>: ' +
         'ela sobe um pouco e fica com <strong>brilho nas ' +
         'bordas</strong>. Toque nela de novo pra desmarcar.',
       'Selecione <strong>uma de cada vez</strong>, até ' +
         '<strong>3 cartas</strong> — deslizar sobre a mão não ' +
         'seleciona nada. Com cartas selecionadas, arrastar uma ' +
         'delas <strong>de lado</strong> reposiciona o grupo ' +
         'junto: as outras abrem espaço e o tracejado marca a ' +
         'vaga.']) +
    passo(
      '<span class="tela-escolhidas">' +
        telaCartaHtml(14, 'frente', 'escolhida girada') +
        telaCartaHtml(15, 'frente', 'escolhida girada') + '</span>' +
        telaSetaCimaHtml() +
        '<img class="tela-botao-img" src="' + BOTAO_JOGAR_IMG +
        '" alt="" draggable="false">',
      'Escolher a formação',
      ['<strong>Toque numa carta de cada vez</strong> pra ' +
         'selecionar, até <strong>3 cartas</strong> — a ' +
         'selecionada sobe um pouco e fica com <strong>brilho ' +
         'nas bordas</strong>, também esperando a vez. ' +
         'Deslizar sobre a mão não seleciona nada.',
       '<strong>Arraste as selecionadas juntas pra cima</strong> ' +
         'pra virarem a opção na frente — pode ser <strong>rápido ' +
         'e meio de lado</strong>, pegando a carta e já subindo. ' +
         'Enquanto você segura subindo, as cartas ficam ' +
         '<strong>na frente de todas</strong> lá em cima; ao ' +
         'soltar, elas se posicionam junto das demais. ' +
         'Elas <strong>saem da ' +
         'mão</strong>, sem ficar outra igual embaixo. Na ' +
         'abertura, a <strong>área tracejada</strong> aparece ' +
         'só pra quem abre a disputa — esperando o adversário, ' +
         'não há retângulo. Ao encostar nela, ' +
         'ela e a flecha <strong>acendem</strong>; já tendo carta ' +
         'na mesa, não há tracejado — as escolhidas ficam ' +
         '<strong>sobrepostas à formação da mesa</strong>, no ' +
         '<strong>mesmo tamanho</strong> dela, deslocadas pra ' +
         'baixo e pra esquerda e inclinadas em leque — uma só ' +
         'já nasce inclinada. Toque no ' +
         '<strong>JOGAR</strong> ao lado das escolhidas; ele só ' +
         'acende se a formação superar a da mesa.',
       'Toque numa selecionada pra desmarcar; toque numa ' +
         'escolhida pra ela voltar pra mão (a de declarar ' +
         'reabre a declaração). Segurando <strong>uma</strong> ' +
         'escolhida e arrastando pra baixo, volta <strong>só ' +
         'ela</strong>, pra vaga que você escolher na mão — as ' +
         'outras ficam na frente; a mão abre espaço e o ' +
         'tracejado mostra onde ela desce.',
       'Quando o adversário joga, a carta dele ' +
         '<strong>não está na mesa antes</strong>: a formação ' +
         '<strong>entra pela esquerda</strong>, surge ' +
         'deslizando e pousa sobre a ' +
         'que estava na mesa por um instante. Quem vence a ' +
         'disputa cobre as superadas: elas <strong>descem por ' +
         'trás da vencedora até o meio da tela</strong>, ' +
         '<strong>no mesmo tamanho</strong>, uma atrás da ' +
         'outra, <strong>param ali e giram</strong> (ou viram ' +
         'a face), cada uma com <strong>Evoluiu</strong> ou ' +
         '<strong>Estourou</strong> no topo dela, ' +
         '<strong>sem desaparecer</strong>. Depois de evoluir, ' +
         'a mesma carta <strong>desce e se junta à mão do ' +
         'dono</strong> — a mão abre espaço e ela encaixa na ' +
         'vaga, sem outra igual já estar lá; esperando, ela ' +
         'vai embora pela direita. ' +
         'Enquanto isso a formação vencedora sobe pro centro. ' +
         'Tudo deslizando no meio da tela, ' +
         'entre a mesa e a sua mão.']) +
    passo(
      '<span class="tela-leque">' +
        telaCartaHtml(4, 'frente', 'c1 girada') +
        telaCartaHtml(5, 'frente', 'c2 girada') +
        telaCartaHtml(11, 'frente', 'c3 girada') +
        '<span class="tela-contorno"></span>' +
        telaCartaHtml(15, 'frente', 'c5 girada') + '</span>' +
        '<span class="tela-seta" aria-hidden="true">' +
        '<svg viewBox="0 0 52 30"><path d="M4 22 Q 26 2 44 13 ' +
        'M36 6 L45 14 L35 18" fill="none" stroke="currentColor" ' +
        'stroke-width="4" stroke-linecap="round" ' +
        'stroke-linejoin="round"/></svg></span>',
      'Reordenar a mão',
      ['<strong>Puxe pra baixo</strong> pra pegar e reposicionar: ' +
         'numa carta não selecionada pega <strong>só ela</strong>, ' +
         'em qualquer ponto dela; numa selecionada pega o ' +
         '<strong>grupo selecionado junto</strong>. ' +
         'Arrastar uma selecionada de lado continua valendo.',
       'Arrastando, as cartas acompanham o dedo pra baixo e ' +
         'saem em parte da tela, sem tapar a mão; o ' +
         '<strong>contorno tracejado</strong> mostra onde cada uma ' +
         'fica. Ao soltar, a seleção sai — as cartas descem sem ' +
         'brilho na nova posição, jogando ou esperando.',
       '<strong>Toque numa carta e já arraste de lado</strong>, ' +
         'sem soltar: ela reposiciona <strong>na hora</strong>, ' +
         'sozinha se não estava selecionada, ou com o grupo se ' +
         'estava. Ergueu uma carta ou o ' +
         'grupo e deslocou de lado, ao soltar desce na ' +
         '<strong>nova posição</strong> — não volta pra origem.']) +
    passo(
      '<span class="tela-escolhidas">' +
        telaCartaHtml(14, 'verso', '') +
        telaCartaHtml(0, 'verso', 'girada') + '</span>' +
        '<span class="tela-declarar">' +
        '<span class="linha">1ª carta <span class="chip aceso">' +
        '16</span><span class="chip">2</span></span>' +
        '<span class="linha">2ª carta ? ' +
        '<span class="setinha">‹</span>' +
        '<span class="valor">11</span>' +
        '<span class="setinha">›</span></span></span>',
      'Declarar o valor',
      ['Uma carta por vez, num popup sobre a metade de baixo ' +
         'das cartas do adversário; a carta da vez fica com ' +
         '<strong>borda vermelha</strong> e a sua mão continua ' +
         'acesa.',
       'Nível 3: toque num dos <strong>dois valores ' +
         'impressos</strong>; tocar de novo desclica.',
       'Curinga: <strong>setinhas ‹ ›</strong> — segurando o ' +
         'dedo, o número vai sozinho, cada vez mais rápido; ' +
         'soltou, parou.',
       'Determinou o valor, o selo <strong>vale N</strong> já ' +
         'aparece na carta (menor, no canto do rodapé, se a ' +
         'vizinha tampar embaixo) e ela vem pra frente. ' +
         '<strong>Tocar em qualquer outra parte da tela ' +
         'confirma</strong> na hora e avança pra próxima; sem ' +
         'tocar, confirma logo que você para de mexer (sem ' +
         'espera — só não corta os toques rápidos nas ' +
         'setinhas). Tocar numa já declarada reabre o campo, ' +
         'que fica aberto até você mudar o valor. No fim, o ' +
         'JOGAR habilita se superar.']) +
    passo(
      '<span class="tela-topo">' +
        '<img class="tela-botao-img" src="' + BOTAO_PASSAR_VEZ_IMG +
        '" alt="" draggable="false">' +
        '<img class="tela-botao-img" src="' + BOTAO_JOGAR_IMG +
        '" alt="" draggable="false"></span>',
      'Jogar ou passar',
      ['Na sua vez aparece “Sua vez” em vermelho piscando, toca um sonzinho e a borda da tela pisca duas vezes. ' +
        'No fim da rodada, quem ganhou ouve uma fanfarra e quem perdeu ouve três notas descendo; ' +
         'a Rodada fica num dentinho ' +
         'abaixo do cabeçalho.',
       '<strong>JOGAR</strong> fica ao lado das escolhidas; se ' +
         'demorar, ele pisca pra lembrar (10, 20 e 30 segundos).',
       '<strong>PASSAR A VEZ</strong> fica no topo, sempre ' +
         'visível — apagado fora da sua vez.',
       'Passar encerra a disputa e traz uma carta de fora pra ' +
         'dentro.',
       'Minimizou, bloqueou a tela, trocou de aba ou reabriu a ' +
         'página? Volte pra ela: o jogo <strong>reconecta ' +
         'sozinho</strong> e busca a partida atualizada, sem ' +
         'recarregar na mão.']) +
    passo(
      '<span class="tela-fora">' +
        telaCartaHtml(7, 'frente', '') +
        telaCartaHtml(8, 'frente', '') + '</span>' +
        '<span class="tela-panela">' +
        telaCartaHtml(0, 'panelaSem', '') + '</span>' +
        telaSetaCimaHtml() +
        '<span class="tela-botao-jogo">VOLTAR ESTA CARTA DA ' +
        'PANELA</span>',
      'Panela e cartas de fora',
      ['Toque na <strong>Panela</strong>: as cartas de fora ' +
         'abrem em leque, com o fundo escurecido.',
       'Ao passar, <strong>arraste a carta de fora pra ' +
         'cima</strong> (a setinha mostra) e toque em ' +
         '<strong>VOLTAR ESTA CARTA DA PANELA</strong>.',
       'Ela volta no mesmo nível, sem estourar; curinga nunca ' +
         'volta.',
       'Quando o adversário passa, suas cartas da formação ' +
         'descem já se encaixando atrás da Panela: foram ' +
         'pra fora.']) +
    passo(
      '<span class="tela-topo"><span class="tela-selo">Convite' +
        '</span><span class="tela-selo">Placar</span>' +
        '<span class="tela-estrelas">★☆</span></span>' +
        telaCartaHtml(0, 'panelaCom', ''),
      'Placar, convite e tela',
      ['<strong>Placar</strong> mostra as estrelas de cada um — ' +
         'quem fizer a 2ª vence a partida.',
       '<strong>Convite</strong> reabre o código e o QR Code ' +
         'da sala.',
       '☀/☾ alterna claro e escuro. No celular, jogue com a ' +
         '<strong>tela em pé</strong>; no iPad ou tablet, deitado ' +
         'pode — e tudo cresce <strong>proporcional à tela</strong>, ' +
         'cartas maiores no iPad.',
       'A tela do jogo fica <strong>fixa no tamanho do ' +
         'aparelho</strong>: arrastar pra cima ou pra baixo não ' +
         'move a página. Só rolam por dentro o Como jogar, as ' +
         'janelas e a lista de quem já entrou.']);
  }
  function regrasHtml() {
    var escalada = ui.view ? ui.view.escalada : ui.escaladaCriar;
    return '<div class="regras-topo"><h2 id="regras-titulo">' +
      'Como jogar</h2>' +
      '<button type="button" class="regras-fechar" ' +
      'data-action="fechar-modal" aria-label="Fechar">✕</button>' +
      '</div>' +
      '<div class="regras-abas" role="tablist" ' +
      'aria-label="Como jogar">' +
      '<button type="button" class="regras-aba ativa" ' +
      'id="aba-regras" role="tab" aria-selected="true" ' +
      'aria-controls="painel-regras" data-action="regras-aba" ' +
      'data-aba="regras">Regras do jogo</button>' +
      '<button type="button" class="regras-aba" id="aba-mexer" ' +
      'role="tab" aria-selected="false" ' +
      'aria-controls="painel-mexer" data-action="regras-aba" ' +
      'data-aba="mexer">Como mexer na tela</button></div>' +
      '<div class="regras-painel ativo" id="painel-regras" ' +
      'role="tabpanel" aria-labelledby="aba-regras">' +
      '<p><strong>Objetivo:</strong> apresentar uma formação e ficar ' +
      'sem nenhuma Pipoca dentro da Panela. A 1ª vitória põe a ' +
      'estrela ★ na sua Panela; a 2ª vence a partida. Na 2ª, a ' +
      'panela de pressão estoura para todos, as duas estrelas ' +
      'saem uma de cada vez e aparece quem venceu, com o nome ' +
      'na cor que ele escolheu — toque na tela depois do nome ' +
      'para fechar.</p>' +
      '<p><strong>Jogadores:</strong> número par (2, 4, 6... até 20). ' +
      'Cada par joga com um deck; você recebe 8 Pipocas no Nível 1 ' +
      '(amarelo escuro). Ao evoluir, a cor clareia: Nível 2 ' +
      'amarelo claro, Nível 3 amarelo pálido e Nível 4 branco. ' +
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
          'na potência máxima. A resposta precisa ser mais forte ' +
          'e respeitar a ordem da quantidade: mesma quantidade ' +
          'ou uma carta a mais — de uma carta não se pula direto ' +
          'pra três. Exceção de potência: categoria mais forte ' +
          'com menos cartas pode, como o par superando a ' +
          'sequência de três. Única ' +
          'exceção da abertura: se forem as suas últimas cartas ' +
          'de dentro, pode apresentar a formação inteira pra ' +
          'esvaziar a Panela e vencer a rodada.</p>'
        : '<p><strong>Sem Escalada:</strong> a abertura pode ter ' +
          'qualquer tamanho e pode responder com qualquer formação ' +
          'mais forte, de qualquer tamanho.</p>') +
      '<p><strong>Declarar:</strong> carta de dois valores ' +
      'impressos (Nível 3) declara um deles; curinga (Nível 4) ' +
      'declara qualquer valor de 1 a 16, uma carta por vez ' +
      'num popup sobre a metade de baixo das cartas do ' +
      'adversário, com a sua mão acesa e dá pra continuar ' +
      'escolhendo as outras cartas em qualquer ordem. ' +
      'Determinou o valor, o selo vale N já aparece na ' +
      'carta (menor, no canto do rodapé, se a vizinha ' +
      'tampar embaixo) e ela vem pra frente; tocar em ' +
      'qualquer outra parte da tela confirma na hora (ou ' +
      'confirma ' +
      'logo que você para de mexer, sem espera) e avança ' +
      'pra próxima. Tocar numa já declarada reabre o campo, ' +
      'que não some enquanto o valor não mudar. O Jogar só ' +
      'habilita se a formação superar a da mesa.</p>' +
      '<p><strong>Trinca de 16 é insuperável:</strong> nem outra ' +
      'trinca de 16 empata, porque a resposta precisa superar. O ' +
      'jogo mostra a jogada, declara que o dono ganhou a disputa e ' +
      'o próximo só passa — o botão PASSAR A VEZ pisca e já abre a ' +
      'escolha da carta <em>de fora</em> que volta para dentro da ' +
      'Panela (sem carta elegível fora, estoura uma de dentro). ' +
      'É a única formação insuperável: par de 16, por exemplo, ' +
      'ainda pode receber uma trinca.</p>' +
      '<p><strong>Formação superada:</strong> o dono recolhe as ' +
      'cartas pra dentro da Panela e cada uma sobe de nível ' +
      '(Nível 1 vira 2, 2 vira 3, 3 vira 4 e o 4 continua ' +
      'curinga) ' +
      '(gira ou vira a face): a animação escreve <em>Evoluiu</em> ' +
      'no topo dela; quando ela vira curinga (Nível 4), ou já ' +
      'era curinga e é superada, escreve <em>Estourou</em>. Nos ' +
      'dois casos ela volta pra dentro da sua Panela como ' +
      'curinga, pra usar de novo — curinga vencido não sai ' +
      'de vez.</p>' +
      '<p><strong>Passar</strong> encerra a disputa: quem passa traz ' +
      'uma carta de fora para dentro, no mesmo nível, sem ' +
      'estourar nem evoluir — ela só volta (curinga de fora ' +
      'nunca volta; sem carta elegível fora, evolui/estoura ' +
      'uma de dentro — se for curinga, continua dentro como ' +
      'curinga). Pra escolher a que volta, arraste a carta de ' +
      'fora pra cima, como pede a seta, e toque em VOLTAR ESTA ' +
      'CARTA DA PANELA. O dono da formação põe aquelas cartas ' +
      'fora, sem mudar de nível, e abre-se uma nova disputa.</p>' +
      '<p><strong>Começo:</strong> na 1ª rodada, sorteio. Nas ' +
      'seguintes, quem abre gira para o próximo da ordem. Nova ' +
      'rodada redistribui as cartas no Nível 1, mantendo as ' +
      'estrelas. No começo de cada rodada, suas 8 cartas se ' +
      'desdobram na mão; a vez aparece quando terminam de ' +
      'pousar.</p>' +
      '</div>' +
      '<div class="regras-painel" id="painel-mexer" ' +
      'role="tabpanel" aria-labelledby="aba-mexer">' +
      comoMexerHtml() + '</div>' +
      '<button type="button" class="botao regras-entendi" ' +
      'data-action="fechar-modal">Entendi</button>';
  }
  function abrirRegras() {
    openModal(regrasHtml(), 'modal-regras');
  }

  /* ---------- v68: vídeo "como jogar" dentro do jogo ----------
     Igual ao Sea Salt: o vídeo (720x1280, 2min43s, ~12,2MB) vai
     embutido em base64 em 14 arquivos separados
     (video-parte-1.js … video-parte-14.js, ~1,2MB cada — um
     arquivo só estourava o limite de tamanho do push), baixados
     em sequência SOB DEMANDA só quando a pessoa toca em
     "Ver o vídeo" — a página do jogo continua leve. Mostra
     "Preparando o vídeo… X%" enquanto baixa; depois toca de blob.
     Tela cheia, sem lista de capítulos: setas simples de pontas
     abertas nas laterais trocam de capítulo; dois toques rápidos
     numa metade voltam ou avançam 10s; toque no centro
     pausa/toca. Abrir/fechar não perde estado da partida; o som
     só existe com o vídeo aberto. */
  var VIDEO_CAPITULOS = [
    { titulo: 'Abertura', tempo: 0 },
    { titulo: 'O objetivo', tempo: 7.28 },
    { titulo: 'Dentro e fora da Panela', tempo: 19.65 },
    { titulo: 'As formações', tempo: 33.79 },
    { titulo: 'Escalada', tempo: 50.24 },
    { titulo: 'Sua vez', tempo: 66.18 },
    { titulo: 'Declarar', tempo: 81.38 },
    { titulo: 'Estourou!', tempo: 102.1 },
    { titulo: 'Passar a vez', tempo: 122.12 },
    { titulo: 'Mexendo na tela', tempo: 137.75 },
    { titulo: 'Jogar junto', tempo: 152.71 }
  ];
  var VIDEO_DURACAO = 162.89;
  function videoTempoTexto(segundos) {
    var total = Math.max(0, Math.floor(segundos || 0));
    var min = Math.floor(total / 60);
    var seg = total % 60;
    return min + ':' + (seg < 10 ? '0' : '') + seg;
  }
  function videoCapituloAtual(tempo) {
    var atual = 0;
    VIDEO_CAPITULOS.forEach(function (cap, i) {
      if (tempo >= cap.tempo) atual = i;
    });
    return atual;
  }
  /* destino da seta: direita = próximo capítulo (-1 no último, não
     faz nada); esquerda = início do capítulo atual se já passou de
     3s dele, senão o anterior (no primeiro, o próprio início) */
  function videoCapituloDestino(tempo, delta) {
    var atual = videoCapituloAtual(tempo);
    if (delta > 0) {
      return atual < VIDEO_CAPITULOS.length - 1 ? atual + 1 : -1;
    }
    if (tempo - VIDEO_CAPITULOS[atual].tempo > 3) return atual;
    return Math.max(0, atual - 1);
  }
  function videoSetaSvg(esquerda) {
    return '<svg viewBox="0 0 48 48" aria-hidden="true">' +
      '<polyline points="' + (esquerda ? '32,5 18,24 32,43' :
        '16,5 30,24 16,43') + '"/></svg>';
  }
  function videoFecharHtml() {
    return '<button class="video-fechar" type="button" ' +
      'data-action="fechar-modal" aria-label="Fechar o vídeo">✕</button>';
  }
  function videoJogadorHtml() {
    return '<div class="video-jogador">' +
      '<video class="video-jogador-video" playsinline preload="auto" ' +
      'aria-label="Vídeo animado de como jogar Pipoca"></video>' +
      '<div class="video-veu" aria-hidden="true"></div>' +
      '<button class="video-toque" type="button" ' +
      'aria-label="Tocar ou pausar o vídeo"></button>' +
      '<span class="video-capitulo-nome" aria-hidden="true"></span>' +
      '<button class="video-seta video-seta-esq" type="button" ' +
      'data-video-capitulo="-1" aria-label="Capítulo anterior">' +
      videoSetaSvg(true) + '</button>' +
      '<button class="video-seta video-seta-dir" type="button" ' +
      'data-video-capitulo="1" aria-label="Próximo capítulo">' +
      videoSetaSvg(false) + '</button>' +
      '<span class="video-feedback esq" aria-hidden="true">−10s</span>' +
      '<span class="video-feedback dir" aria-hidden="true">+10s</span>' +
      videoFecharHtml() +
      '<span class="video-play-icone" aria-hidden="true">▶</span>' +
      '<div class="video-baixo">' +
      '<span class="video-tempo">0:00 / ' + videoTempoTexto(VIDEO_DURACAO) +
      '</span>' +
      '<input class="video-progresso" type="range" min="0" max="' +
      VIDEO_DURACAO + '" step="0.1" value="0" ' +
      'aria-label="Progresso do vídeo">' +
      '</div></div>';
  }
  function videoPreparandoHtml(pct) {
    return '<div class="video-jogador video-espera">' +
      videoFecharHtml() +
      '<p class="video-preparando" role="status">Preparando o vídeo… ' +
      '<span class="video-preparando-pct">' + pct + '%</span></p>' +
      '<div class="video-preparando-trilho"><span class="video-preparando-barra" ' +
      'style="width:' + pct + '%"></span></div></div>';
  }
  function videoErroHtml() {
    return '<div class="video-jogador video-espera">' +
      videoFecharHtml() +
      '<p class="legenda">Não consegui preparar o vídeo agora. ' +
      'Confira a conexão e tente de novo.</p>' +
      '<button class="botao" type="button" ' +
      'data-action="video-tentar-de-novo">Tentar de novo</button></div>';
  }
  function mostrarFeedbackVideo(lado) {
    var fb = $modal.querySelector('.video-feedback.' +
      (lado < 0 ? 'esq' : 'dir'));
    if (!fb) return;
    fb.classList.add('visivel');
    clearTimeout(ui.videoFeedbackTimer);
    ui.videoFeedbackTimer = setTimeout(function () {
      fb.classList.remove('visivel');
    }, 700);
  }
  function mostrarNomeCapituloVideo(indice) {
    var nome = $modal.querySelector('.video-capitulo-nome');
    if (!nome || !VIDEO_CAPITULOS[indice]) return;
    nome.textContent = VIDEO_CAPITULOS[indice].titulo;
    nome.classList.add('visivel');
    clearTimeout(ui.videoCapituloTimer);
    ui.videoCapituloTimer = setTimeout(function () {
      nome.classList.remove('visivel');
    }, 1800);
  }
  function ligarVideoJogador() {
    var video = $modal.querySelector('video.video-jogador-video');
    if (!video || video.dataset.ligado) return;
    video.dataset.ligado = '1';
    var icone = $modal.querySelector('.video-play-icone');
    var tempo = $modal.querySelector('.video-tempo');
    var progresso = $modal.querySelector('.video-progresso');
    function duracaoVideo() {
      return isFinite(video.duration) && video.duration > 0
        ? video.duration : VIDEO_DURACAO;
    }
    function atualizar() {
      var duracao = duracaoVideo();
      if (tempo) tempo.textContent = videoTempoTexto(video.currentTime) +
        ' / ' + videoTempoTexto(duracao);
      if (progresso && document.activeElement !== progresso) {
        progresso.max = duracao;
        progresso.value = video.currentTime;
      }
      if (icone) icone.classList.toggle('visivel', video.paused);
    }
    function alternarPlay() {
      if (video.paused) {
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
      } else video.pause();
    }
    function saltar(delta) {
      video.currentTime = Math.max(0,
        Math.min(duracaoVideo(), video.currentTime + delta));
      mostrarFeedbackVideo(delta);
      atualizar();
    }
    /* setas: um toque troca de capítulo, sem conflito com o salto */
    $modal.querySelectorAll('[data-video-capitulo]').forEach(function (el) {
      el.addEventListener('click', function () {
        var delta = Number(el.getAttribute('data-video-capitulo')) || 0;
        var destino = videoCapituloDestino(video.currentTime, delta);
        if (destino < 0) return; /* último capítulo: direita não passa */
        video.currentTime = VIDEO_CAPITULOS[destino].tempo;
        mostrarNomeCapituloVideo(destino);
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
        atualizar();
      });
    });
    /* toque na tela: centro pausa/toca na hora; dois toques rápidos
       na metade direita avançam 10s, na esquerda voltam 10s; um
       toque só na lateral pausa/toca após a janela do duplo toque */
    var toque = $modal.querySelector('.video-toque');
    if (toque) {
      toque.addEventListener('click', function (ev) {
        var caixa = toque.getBoundingClientRect();
        var x = caixa.width > 0
          ? (ev.clientX - caixa.left) / caixa.width : 0.5;
        var lado = x < 0.4 ? -1 : (x > 0.6 ? 1 : 0);
        var agora = Date.now();
        if (!lado) {
          clearTimeout(ui.videoToqueTimer);
          ui.videoToqueLado = null;
          alternarPlay();
          return;
        }
        if (ui.videoToqueLado === lado &&
            agora - (ui.videoToqueQuando || 0) < 350) {
          clearTimeout(ui.videoToqueTimer);
          ui.videoToqueLado = null;
          saltar(lado * 10);
          return;
        }
        ui.videoToqueLado = lado;
        ui.videoToqueQuando = agora;
        clearTimeout(ui.videoToqueTimer);
        ui.videoToqueTimer = setTimeout(function () {
          ui.videoToqueLado = null;
          if (ui.videoAberto && document.contains(video)) alternarPlay();
        }, 350);
      });
    }
    if (progresso) {
      progresso.addEventListener('input', function () {
        video.currentTime = Number(progresso.value) || 0;
        atualizar();
      });
    }
    video.addEventListener('timeupdate', atualizar);
    video.addEventListener('loadedmetadata', atualizar);
    video.addEventListener('play', atualizar);
    video.addEventListener('pause', atualizar);
    video.addEventListener('ended', atualizar);
    atualizar();
  }
  function videoBlobUrlDeBase64(b64) {
    var binario = atob(b64);
    var bytes = new Uint8Array(binario.length);
    for (var i = 0; i < binario.length; i++) {
      bytes[i] = binario.charCodeAt(i);
    }
    return URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  }
  var VIDEO_PARTES = 14;
  /* tamanhos dos arquivos video-parte-N.js, para o progresso somado */
  var VIDEO_PARTES_BYTES = [1166660, 1166660, 1166660, 1166660,
    1166660, 1166660, 1166660, 1166660, 1166660, 1166661,
    1166662, 1166662, 1166662, 1166658];
  function baixarVideoParte(indice, aoFracao) {
    return fetch('video-parte-' + (indice + 1) + '.js?v=92')
      .then(function (resp) {
        if (!resp.ok) {
          throw new Error('video-parte-' + (indice + 1) + ' ' + resp.status);
        }
        if (!resp.body || !resp.body.getReader) {
          return resp.text().then(function (texto) {
            aoFracao(1);
            return texto;
          });
        }
        var leitor = resp.body.getReader();
        var pedacos = [];
        var recebido = 0;
        var esperado = VIDEO_PARTES_BYTES[indice] || 0;
        function ler() {
          return leitor.read().then(function (resultado) {
            if (resultado.done) {
              aoFracao(1);
              return new Blob(pedacos).text();
            }
            pedacos.push(resultado.value);
            recebido += resultado.value.length;
            if (esperado > 0) {
              aoFracao(Math.min(1, recebido / esperado));
            }
            return ler();
          });
        }
        return ler();
      })
      .then(function (texto) {
        var script = document.createElement('script');
        script.textContent = texto;
        document.body.appendChild(script);
        script.remove();
        if (!window.PIPOCA_VIDEO_PARTES ||
            typeof window.PIPOCA_VIDEO_PARTES[indice] !== 'string' ||
            !window.PIPOCA_VIDEO_PARTES[indice]) {
          throw new Error('video-parte-' + (indice + 1) + ' vazia');
        }
      });
  }
  function baixarVideoDados(aoProgresso) {
    if (window.PIPOCA_VIDEO_B64) {
      return Promise.resolve(window.PIPOCA_VIDEO_B64);
    }
    /* partes em sequência, progresso somado de todas */
    var cadeia = Promise.resolve();
    for (var i = 0; i < VIDEO_PARTES; i++) {
      (function (indice) {
        cadeia = cadeia.then(function () {
          return baixarVideoParte(indice, function (fracao) {
            aoProgresso(Math.min(99, Math.floor(
              (indice + fracao) / VIDEO_PARTES * 100)));
          });
        });
      })(i);
    }
    return cadeia.then(function () {
      var partes = window.PIPOCA_VIDEO_PARTES || [];
      for (var j = 0; j < VIDEO_PARTES; j++) {
        if (typeof partes[j] !== 'string' || !partes[j]) {
          throw new Error('video-parte-' + (j + 1) + ' faltando');
        }
      }
      window.PIPOCA_VIDEO_B64 = partes.join('');
      window.PIPOCA_VIDEO_PARTES = null; /* libera as partes, fica o todo */
      aoProgresso(100);
      return window.PIPOCA_VIDEO_B64;
    }).catch(function (erro) {
      /* erro em qualquer parte: limpa para o "Tentar de novo"
         baixar tudo de novo, sem reaproveitar parte quebrada */
      window.PIPOCA_VIDEO_PARTES = null;
      window.PIPOCA_VIDEO_B64 = null;
      throw erro;
    });
  }
  function abrirVideo(forcar) {
    ui.videoAberto = true;
    if (ui.videoBlobUrl && !forcar) {
      openModal(videoJogadorHtml(), 'modal-video');
      ui.videoAberto = true;
      var videoPronto = $modal.querySelector('video.video-jogador-video');
      if (videoPronto) {
        videoPronto.src = ui.videoBlobUrl;
        ligarVideoJogador();
        var promessaPronta = videoPronto.play();
        if (promessaPronta && promessaPronta.catch) {
          promessaPronta.catch(function () {});
        }
      }
      return;
    }
    openModal(videoPreparandoHtml(0), 'modal-video');
    ui.videoAberto = true;
    if (!ui.videoCarregando || forcar) {
      ui.videoCarregando = baixarVideoDados(function (pct) {
        var pctEl = $modal.querySelector('.video-preparando-pct');
        var barra = $modal.querySelector('.video-preparando-barra');
        if (pctEl) pctEl.textContent = pct + '%';
        if (barra) barra.style.width = pct + '%';
      }).then(function (b64) {
        ui.videoBlobUrl = videoBlobUrlDeBase64(b64);
        ui.videoCarregando = null;
        return ui.videoBlobUrl;
      }).catch(function (erro) {
        ui.videoCarregando = null;
        throw erro;
      });
    }
    ui.videoCarregando.then(function () {
      if (!ui.videoAberto) return;
      openModal(videoJogadorHtml(), 'modal-video');
      ui.videoAberto = true;
      var video = $modal.querySelector('video.video-jogador-video');
      if (video) {
        video.src = ui.videoBlobUrl;
        ligarVideoJogador();
        var promessa = video.play();
        if (promessa && promessa.catch) promessa.catch(function () {});
      }
    }).catch(function () {
      if (!ui.videoAberto) return;
      openModal(videoErroHtml(), 'modal-video');
      ui.videoAberto = true;
    });
  }

  /* ---------- tela inicial ---------- */
  /* Tela inicial da prévia aprovada (v36; v56 sem as
     bandeirinhas/toldo acima do logo): logo recortado
     flutuando e botões orgânicos estilo
     adesivo, na paleta do logo, no claro e no escuro. SÓ a tela
     inicial (e a entrada pelo convite) muda — mesa e sala de
     espera intactas. As pipocas decorativas ficam presas à área
     do logo (cantos de cima, atrás dele): NUNCA sobre o campo
     "Seu nome", que vem depois no fluxo, com margem e z-index
     próprios, em retrato, paisagem e iPad. */
  var LOGO_INICIAL = 'data:image/webp;base64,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';
  function logoInicialHtml() {
    return '<h1 class="logo-inicial-wrap">' +
      '<img class="pipoca-solto p1" src="' + PIPOCA_ESCALADA_IMG +
      '" alt="" aria-hidden="true" draggable="false">' +
      '<img class="pipoca-solto p2" src="' + PIPOCA_ESCALADA_IMG +
      '" alt="" aria-hidden="true" draggable="false">' +
      '<img class="logo-inicial" src="' + LOGO_INICIAL +
      '" alt="Pipoca" width="760" height="473"></h1>';
  }
  function comoJogarInicialHtml() {
    return '<div class="regras-atalhos-inicio">' +
      '<button type="button" ' +
      'class="como-jogar-link como-jogar-inicio" ' +
      'data-action="regras">' +
      '<svg viewBox="0 0 48 48" aria-hidden="true">' +
      '<path d="M24 10c-4-3-10-4-16-3v28c6-1 12 0 16 3 ' +
      '4-3 10-4 16-3V7c-6-1-12 0-16 3z" fill="#fffaf0" ' +
      'stroke="#c8101c" stroke-width="3" ' +
      'stroke-linejoin="round"/>' +
      '<path d="M24 10v28" stroke="#c8101c" stroke-width="3"/>' +
      '<circle cx="35" cy="33" r="9" fill="#f5a623" ' +
      'stroke="#fffaf0" stroke-width="3"/>' +
      '<text x="35" y="38" text-anchor="middle" font-size="13" ' +
      'font-weight="900" fill="#6b3410">?</text></svg>' +
      'Como jogar</button>' +
      '<button type="button" ' +
      'class="como-jogar-link como-jogar-inicio" ' +
      'data-action="ver-video">' +
      '<svg viewBox="0 0 48 48" aria-hidden="true">' +
      '<rect x="6" y="11" width="36" height="26" rx="6" ' +
      'fill="#fffaf0" stroke="#c8101c" stroke-width="3"/>' +
      '<path d="M21 18l11 6-11 6z" fill="#e01e26"/></svg>' +
      'Ver o vídeo</button></div>';
  }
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
    document.body.classList.add('na-inicio');
    atualizarVez();
    atualizarBolinhaStatus();
    atualizarBotoesCabecalho();
    if (ui.pendingInvite) return renderInviteLanding();
    var salva = savedGame();
    var nomeOk = nomePreenchido(
      ui.nomeDigitado != null ? ui.nomeDigitado
        : (localStorage.getItem('pipoca-nome') || ''));
    var cinza = nomeOk ? '' : ' cinza-sem-nome';
    $app.innerHTML =
      '<section class="inicio">' +
      logoInicialHtml() +
      nomeCampoHtml() +
      '<div class="inicio-botoes">' +
      (salva
        ? '<button type="button" class="botao grande continuar' +
          cinza + '" data-action="continuar-salva" data-criar-sala' +
          attrsExigeNome() + '>Continuar partida salva</button>'
        : '') +
      /* Criar uma sala com a Escalada DENTRO do botão (v56,
         prévia aprovada), sem ícone: a pipoca da foto/logo é o
         compartimento, palavra e interruptor sobre ela. Tocar
         nela liga/desliga; tocar no resto cria a sala. */
      '<div class="criar-bloco">' +
      '<div class="criar-composto' + cinza + '">' +
      '<button type="button" class="criar-main' + cinza +
      '" data-action="criar-sala" data-criar-sala' + attrsExigeNome() +
      '>Criar uma sala</button>' +
      '<button type="button" class="escalada-dentro' +
      (ui.escaladaCriar ? ' ligada' : '') +
      '" data-action="alternar-escalada" role="switch" ' +
      'aria-checked="' + (ui.escaladaCriar ? 'true' : 'false') +
      '" aria-label="Escalada: quem abre a disputa começa com ' +
      'uma carta só">' +
      '<img class="escalada-pipoca" src="' + PIPOCA_ESCALADA_IMG +
      '" alt="" aria-hidden="true" draggable="false">' +
      '<span class="escalada-nome">Escalada</span>' +
      '<span class="interruptor" aria-hidden="true">' +
      '<span class="bolinha"></span></span></button>' +
      '</div></div>' +
      /* Entrar abre o popup na frente (v81), não expande mais */
      '<button type="button" class="botao grande entrar' + cinza +
      '" data-action="entrar-sala" data-entrar-sala' + attrsExigeNome() +
      ' aria-haspopup="dialog">Entrar numa sala</button>' +
      '</div>' +
      comoJogarInicialHtml() +
      '<p class="versao">versão ' + VERSAO_ATUAL + '</p>' +
      '</section>';
    ligarCamposInicio();
  }
  /* Quem escaneou o QR Code e ainda não tem nome: só o nome e o
     botão de entrar naquela sala. */
  function renderInviteLanding() {
    document.body.classList.remove('na-mesa');
    document.body.classList.add('na-inicio');
    var nomeOk = nomePreenchido(
      ui.nomeDigitado != null ? ui.nomeDigitado
        : (localStorage.getItem('pipoca-nome') || ''));
    $app.innerHTML =
      '<section class="inicio">' +
      logoInicialHtml() +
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
  }

  /* ---------- sala de espera (lobby) ---------- */
  function renderLobby() {
    document.body.classList.remove('na-mesa');
    document.body.classList.remove('na-inicio');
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
      '<button type="button" class="botao secundario" ' +
      'data-action="ver-video">Ver o vídeo</button>' +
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
    if (replayTesteAtivo()) return;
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
    ui.foraVoltandoUid = null;
    ui.evidenciaUid = null;
    ui.selecionadas = [];
    setTimeout(terminarApresentacaoInsuperavel, 3050);
  }
  function terminarApresentacaoInsuperavel() {
    if (replayTesteAtivo()) return;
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
          (arrasto || arrastoEv || arrastoEsc || arrastoFora)) ||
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
    var vez = '';
    if (view.phase === 'playing' && view.currentId &&
        !maoInicialAtiva()) {
      /* v58: na MINHA vez é "Sua vez" em vermelho luminoso
         piscando (como antes; regrediu na v45/v47 pra
         "Vez de MEU NOME"); esperando o outro, "Vez de NOME"
         alinhado à esquerda cedendo espaço (reticências) pra
         nome longo não cortar o PASSAR A VEZ. A Rodada mora
         num dentinho abaixo do cabeçalho (v51). Delay
         negativo retoma a fase do pisca no redesenho. */
      if (replayTesteAtivo()) {
        /* a vez só aparece depois da fila: durante o replay a
           linha mostra de quem é a ação sendo revista */
        var evReplay = view.lastEvent;
        var atorReplay = evReplay &&
          (evReplay.actorId || evReplay.starterId);
        vez = atorReplay
          ? nomeIdHtml(view, atorReplay) : '';
      } else if (view.currentId === view.youId) {
        var atraso = ui.vezDesde
          ? -(((Date.now() - ui.vezDesde) % 1800) / 1000) : 0;
        vez = '<span class="sua-vez" style="animation-delay:' +
          atraso.toFixed(3) + 's">Sua vez</span>';
      } else {
        vez = 'Vez de ' + nomeIdHtml(view, view.currentId);
      }
    }
    /* PASSAR A VEZ desenhado no canto direito, SEMPRE visível:
       na sua vez clicável (só desabilitado na apresentação da
       trinca de 16, piscando depois); fora da vez visível e
       desabilitado — nunca espaço invisível (v39/v45) */
    var imgPassar = '<img class="botao-img" src="' +
      BOTAO_PASSAR_VEZ_IMG + '" alt="" draggable="false">';
    var passar = minhaVez(view) && !replayTesteAtivo() &&
      !maoInicialAtiva()
      ? '<button type="button" class="botao passar topo' +
        (ativaInsuperavel(view) ? ' piscando' : '') + '" ' +
        'data-action="passar" aria-label="Passar a vez"' +
        (apresentandoInsuperavel(view) ? ' disabled' : '') +
        '>' + imgPassar + '</button>'
      : '<button type="button" class="botao passar topo ' +
        'passar-espera" data-action="passar" disabled ' +
        'aria-disabled="true" aria-label="Passar a vez">' +
        imgPassar + '</button>';
    return '<div class="linha-vez">' +
      '<span class="vez-info">' + vez + '</span>' +
      passar + '</div>';
  }
  /* v95 (prévia preview-sobreposicao-fotos-v2 aprovada, igual
     às fotos físicas): atrás, em cima e deslocada pra direita,
     a formação que já estava na mesa, quase reta; na frente e
     por cima, deslocada pra baixo e pra esquerda, a recém-
     colocada — uma só já inclinada a -11 graus, duas a -11/0,
     três a -11/0/+11, topos subindo pra direita. dy é fração
     da altura da carta (translateY em % / clone em px). */
  function poseSobreposicao(n, frente) {
    var angulos = frente
      ? { 1: [-11], 2: [-11, 0], 3: [-11, 0, 11] }
      : { 1: [0], 2: [-2, 1], 3: [-4, -1, 3] };
    var dys = frente
      ? { 1: [6], 2: [7.2, 0], 3: [8.4, 4.2, 0] }
      : { 1: [0], 2: [3.6, 0], 3: [7.2, 3.6, 0] };
    return { angulos: angulos[n] || angulos[3],
      dys: dys[n] || dys[3] };
  }
  function formacaoAtivaHtml(view) {
    if (!view.active) {
      var abre = replayTesteAtivo()
        ? 'Nova disputa'
        : view.currentId === view.youId
          ? 'Nova disputa — você abre a formação'
          : 'Nova disputa — ' + nomeIdHtml(view, view.currentId) +
            ' abre a formação';
      return '<section class="centro"><div class="centro-cartas-wrap">' +
        '<div class="centro-cartas">' +
        '<div class="centro-vazio">' + abre + '</div></div>' +
        declararPopupHtml(view) + '</div></section>';
    }
    var a = view.active;
    /* v41: sem rótulo "NOME jogou"/"Você jogou" sobre a
       formação ativa, nos dois lados (pedido dele) */
    /* v95: atrás quase reta, deslocada pra direita quando há
       frente por cima (classe com-frente); cartas juntas, a
       seguinte cobre o número da direita da anterior; entrando
       pela esquerda, a real fica escondida atrás dos clones */
    var comFrente = !replayTesteAtivo() && minhaVez(view) &&
      selecionadasFrente().length > 0;
    var poseMesa = poseSobreposicao(a.cards.length, false);
    return '<section class="centro' +
      (comFrente ? ' com-frente' : '') + '">' +
      '<span class="formacao-nome">' +
      esc(formacaoTexto(formacaoAtiva(view))) + '</span>' +
      '<div class="centro-cartas-wrap"><div class="centro-cartas' +
      (ui.entradaSeq === view.seq ? ' entrando' : '') + '">' +
      a.cards.map(function (c, j) {
        /* v114: sem selo vale N na mesa — a legenda da
           formação já diz os valores (Sequência 15–16) */
        return cartaHtml(c, { classe: 'na-mesa',
          declared: c.declared,
          extraAttrs: ' style="transform:translateY(' +
            poseMesa.dys[j] + '%) rotate(' +
            poseMesa.angulos[j] + 'deg);z-index:' +
            (10 + j) + '"'
        });
      }).join('') + '</div>' + declararPopupHtml(view) + '</div>' +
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
  /* v79 (prévia aprovada): selecionada na mão é uma coisa;
     escolhida na frente, outra. Só a da frente forma a opção
     da jogada — e ela não continua representada na mão. */
  /* v109/v110 (prévia preview-selo-lateral aprovada): o
     "vale N" sempre visível — carta tampada pela vizinha
     mostra o selo menor, na horizontal, no canto do rodapé
     que aparece (esquerda, ou direita quando quem tampa é a
     atual da frente, pelo outro lado, inclusive com 2
     cartas); a da frente mantém o selo embaixo, como antes */
  function classeSeloVale(j, total, indiceAtual) {
    if (j === indiceAtual) return 'selo-vale';
    if (indiceAtual >= 0 && indiceAtual < j) {
      return 'selo-vale lateral-dir';
    }
    if (j < total - 1) return 'selo-vale lateral';
    return 'selo-vale';
  }
  /* v111: o vale N é só da carta parada — clone de animação
     (entrada, superada, descida pra fora, voo da mão) nasce
     sem o selo; arrastando, o CSS esconde */
  function removerSeloVale(cl) {
    cl.querySelectorAll('.selo-vale').forEach(function (e) {
      e.remove();
    });
  }
  function selecionadasFrente() {
    return ui.selecionadas.filter(function (s) { return s.frente; });
  }
  /* esperando (ou formação insuperável): nada fica na frente;
     a seleção volta pra mão com brilho, sem sumir */
  function normalizarSelecao(view) {
    if (replayTesteAtivo()) return;
    if (!view || !minhaVez(view) || ativaInsuperavel(view)) {
      ui.selecionadas.forEach(function (s) { s.frente = false; });
    }
  }
  /* opção da frente -> formação (ou null) e se pode jogar */
  function selecaoFormacao(view) {
    var frente = selecionadasFrente();
    if (!frente.length) return null;
    var declarados = frente.map(function (s) {
      return s.declared;
    });
    if (declarados.some(function (d) { return d == null; })) return null;
    return classifyFormation(declarados);
  }
  /* a seleção usa TODAS as cartas de dentro? Apresentar esvazia
     a Panela e vence a rodada — libera a abertura com Escalada */
  function selecaoEsvazia(view) {
    var frente = selecionadasFrente();
    return !!(view && view.you && frente.length &&
      frente.length === view.you.dentro.length);
  }
  function podeJogar(view) {
    if (!view || view.phase !== 'playing' ||
        view.currentId !== view.youId ||
        ativaInsuperavel(view)) {
      return false;
    }
    if (!declaracoesConfirmadas(view)) return false;
    var f = selecaoFormacao(view);
    return !!f && superaFormacao(f, view.active, view.escalada,
      selecaoEsvazia(view));
  }
  function minhaVez(view) {
    return view.phase === 'playing' && view.currentId === view.youId;
  }
  /* área da frente: cartas escolhidas lá em cima, visíveis;
     arrastar uma pra baixo desiste e ela volta pro leque */

  /* Declarar uma por uma (v69, prévia preview-declarar-3s
     aprovada): popup compacto centralizado sobre a segunda
     metade das cartas do adversário (não tampa a primeira
     metade nem as minhas cartas), só a carta da vez — ela
     fica com borda vermelha grossa e brilho. Sem repetir
     "3ª carta": só "Declarar · 3ª carta", controles unidos.
     Nível 3 escolhe um dos dois valores impressos (tocar de
     novo desclica); curinga nas setinhas ‹ valor › (sem
     valor, › começa em 1 e ‹ em 16; trava em 1–16;
     segurando repete acelerando — v53). Sem espera de 3s
     (v71): determinou o valor, o selo "vale N" já aparece
     embaixo da carta e ela vem pra frente das vizinhas,
     mesmo com as outras ainda sem declarar. Qualquer toque
     em outra parte da tela confirma na hora e avança pra
     próxima — tocar direto noutra carta escolhida confirma
     a atual e abre a declaração dela. Sem tocar, só um
     debounce de 1s entre mexidas confirma (v108), pra
     não cortar os toques rápidos nas setinhas (cada toque
     reinicia). Tocar numa já declarada reabre o campo sem
     tempo pra sumir enquanto o valor não mudar; mudou,
     volta o debounce. Terminando a última, o popup some
     direto (sem voltar pra carta do meio) e o JOGAR
     habilita na hora se superar. A mão fica acesa normalmente, pra ver as cartas e
     pensar a estratégia, e dá pra montar a formação em
     qualquer ordem (v67). Esperando o outro, popup
     desabilitado. */
  function cartasDeclararEscolhidas(view) {
    var dentro = {};
    view.you.dentro.forEach(function (c) { dentro[c.uid] = c; });
    return selecionadasFrente().map(function (sel, ordem) {
      return { sel: sel, carta: dentro[sel.uid], ordem: ordem };
    }).filter(function (c) {
      return c.carta && nivelCarta(c.carta) >= 3;
    });
  }
  function declarandoAtivo(view) {
    return !!view && view.phase === 'playing' &&
      minhaVez(view) && !ativaInsuperavel(view) &&
      cartasDeclararEscolhidas(view).length > 0;
  }
  function declaracoesConfirmadas(view) {
    if (!view || !view.you) return true;
    return cartasDeclararEscolhidas(view).every(function (c) {
      return c.sel.declared != null &&
        ui.declararConfirmadas[c.sel.uid];
    });
  }
  function limparTimerDeclarar() {
    if (ui.declararTimer) clearTimeout(ui.declararTimer);
    ui.declararTimer = null;
  }
  /* mantém atual/confirmações coerentes com a seleção: carta
     que saiu ou perdeu o valor sai das confirmadas; a atual
     é a primeira ainda não confirmada, na ordem escolhida */
  function sincronizarDeclarar(view) {
    if (!view || !view.you || view.phase !== 'playing') {
      limparTimerDeclarar();
      ui.declararAtualUid = null;
      ui.declararMexeu = false;
      ui.declararReabertaSemMudar = false;
      return [];
    }
    var cartas = cartasDeclararEscolhidas(view);
    var validas = {};
    cartas.forEach(function (c) {
      if (c.sel.declared != null) validas[c.sel.uid] = true;
    });
    Object.keys(ui.declararConfirmadas).forEach(function (uid) {
      if (!validas[uid]) delete ui.declararConfirmadas[uid];
    });
    var atual = cartas.filter(function (c) {
      return c.sel.uid === ui.declararAtualUid &&
        !ui.declararConfirmadas[c.sel.uid];
    })[0];
    if (!atual) {
      atual = cartas.filter(function (c) {
        return !ui.declararConfirmadas[c.sel.uid];
      })[0] || null;
      ui.declararAtualUid = atual ? atual.sel.uid : null;
      ui.declararMexeu = false;
      ui.declararReabertaSemMudar = false;
      limparTimerDeclarar();
    }
    return cartas;
  }
  function confirmarDeclaracaoAtual(proximaUid, renderizar) {
    var view = ui.view;
    if (!view || !ui.declararAtualUid) return false;
    var cartas = cartasDeclararEscolhidas(view);
    var atual = cartas.filter(function (c) {
      return c.sel.uid === ui.declararAtualUid;
    })[0];
    if (!atual || atual.sel.declared == null) return false;
    ui.declararConfirmadas[atual.sel.uid] = true;
    limparTimerDeclarar();
    ui.declararMexeu = false;
    ui.declararReabertaSemMudar = false;
    var proxima = proximaUid && cartas.filter(function (c) {
      return c.sel.uid === proximaUid &&
        !ui.declararConfirmadas[c.sel.uid];
    })[0];
    if (!proxima) {
      proxima = cartas.filter(function (c) {
        return !ui.declararConfirmadas[c.sel.uid];
      })[0] || null;
    }
    ui.declararAtualUid = proxima ? proxima.sel.uid : null;
    /* próxima já com valor determinado: debounce curto
       confirma, sem esperar (prévia aprovada v71) */
    if (proxima && proxima.sel.declared != null) {
      ui.declararMexeu = true;
      agendarConfirmarDeclaracao();
    }
    if (renderizar !== false) render();
    return true;
  }
  /* sem espera pra mexer: só debounce de 1s depois de parar
     (v108, pedido dele; antes 650ms) — toque rápido repetido
     nas setinhas reinicia e não é cortado; parou de mexer
     por 1s, confirma e o popup avança/some */
  function agendarConfirmarDeclaracao() {
    limparTimerDeclarar();
    if (!ui.declararMexeu || !ui.declararAtualUid) return;
    ui.declararTimer = setTimeout(function () {
      ui.declararTimer = null;
      confirmarDeclaracaoAtual();
    }, 1000);
  }
  function marcarMexeuDeclarar(uid) {
    ui.declararAtualUid = uid;
    delete ui.declararConfirmadas[uid];
    var item = ui.selecionadas.filter(function (s) {
      return s.uid === uid;
    })[0];
    ui.declararMexeu = !!(item && item.declared != null);
    ui.declararReabertaSemMudar = false; /* mudou: debounce volta */
    agendarConfirmarDeclaracao();
  }
  function declararPopupHtml(view) {
    if (!view || view.phase !== 'playing' || !view.you ||
        replayTesteAtivo() ||
        !minhaVez(view) || ativaInsuperavel(view)) return '';
    var cartas = sincronizarDeclarar(view);
    if (!cartas.length || !ui.declararAtualUid) return '';
    var c = cartas.filter(function (x) {
      return x.sel.uid === ui.declararAtualUid;
    })[0];
    if (!c) return '';
    var ativo = declarandoAtivo(view);
    var desabilitado = ativo ? '' : ' disabled';
    var numero = c.ordem + 1;
    var controle;
    if (nivelCarta(c.carta) === 4) {
      controle =
        '<button type="button" class="declarar-seta" ' +
        'data-action="declarar-curinga-passo" data-uid="' +
        esc(c.sel.uid) + '" data-passo="-1"' + desabilitado +
        ' aria-label="Diminuir valor da ' + numero +
        'ª carta (curinga)">‹</button>' +
        '<span class="declarar-valor-curinga" ' +
        'aria-live="polite">' +
        (c.sel.declared == null ? '?' : c.sel.declared) +
        '</span>' +
        '<button type="button" class="declarar-seta" ' +
        'data-action="declarar-curinga-passo" data-uid="' +
        esc(c.sel.uid) + '" data-passo="1"' + desabilitado +
        ' aria-label="Aumentar valor da ' + numero +
        'ª carta (curinga)">›</button>';
    } else {
      controle = cardValues(c.carta.idx).n3.map(function (valor) {
        return '<button type="button" class="declarar-chip" ' +
          'data-action="declarar-valor" data-uid="' +
          esc(c.sel.uid) + '" data-valor="' + valor + '"' +
          desabilitado + ' aria-pressed="' +
          (c.sel.declared === valor ? 'true' : 'false') +
          '" aria-label="Declarar ' + valor + ' na ' + numero +
          'ª carta">' + valor + '</button>';
      }).join('');
    }
    return '<section class="declarar-popup' +
      (ativo ? '' : ' esperando') + '" ' +
      'aria-label="Declarar uma carta por vez">' +
      '<h2>Declarar · ' + numero + 'ª carta</h2>' +
      '<div class="declarar-controle">' + controle +
      '</div></section>';
  }
  function escolhidasHtml(view) {
    if (replayTesteAtivo()) {
      /* v92: com carta na mesa não há tracejado nem flecha.
         v98: na abertura, o retângulo tracejado é só pra quem
         abre — quem está esperando a carta do adversário não
         vê retângulo nenhum (na partida normal já era assim:
         sem ser a vez, escolhidasHtml nem desenha) */
      return '<section class="escolhidas-wrap' +
        (view.active ? ' sobre-mesa' : '') +
        '" aria-hidden="true">' +
        '<div class="escolhidas">' +
        (!view.active && minhaVez(view)
          ? '<div class="escolhidas-vazio"></div>' : '') +
        '</div></section>';
    }
    if (!minhaVez(view)) return '';
    var dentro = {};
    view.you.dentro.forEach(function (c) { dentro[c.uid] = c; });
    var cartas = selecionadasFrente().filter(function (s) {
      return dentro[s.uid];
    });
    var miolo = cartas.length
      ? cartas.map(function (s, j) {
          /* v95: frente das fotos — uma só já a -11 graus */
          var poseFrente = poseSobreposicao(cartas.length, true);
          var giro = poseFrente.angulos[j];
          var precisaDeclarar = nivelCarta(dentro[s.uid]) >= 3 &&
            minhaVez(view) && !ativaInsuperavel(view);
          /* determinou o valor: selo já embaixo e carta pra
             frente das vizinhas, antes de confirmar (v71);
             a da vez fica na frente de todas */
          var comValor = precisaDeclarar && s.declared != null;
          var ehAtual = ui.declararAtualUid === s.uid;
          var indiceAtual = cartas.map(function (x) {
            return x.uid;
          }).indexOf(ui.declararAtualUid);
          return cartaHtml(dentro[s.uid], {
            classe: 'escolhida' + (precisaDeclarar
              ? ' precisa-declarar' +
                (s.declared == null ? ' sem-declarar' : '') +
                (ehAtual ? ' declarando-atual' : '') +
                (comValor ? ' declarada-frente' : '')
              : ''),
            selecionada: true,
            declared: s.declared,
            extraHtml: comValor
              ? '<span class="' +
                classeSeloVale(j, cartas.length, indiceAtual) +
                '">vale ' + s.declared + '</span>' : '',
            extraAttrs: ' style="transform:translateY(' +
              poseFrente.dys[j] + '%) rotate(' + giro +
              'deg);z-index:' +
              (comValor ? (ehAtual ? 40 : 30 + j) : 10 + j) + '"'
          });
        }).join('')
      /* v92: já tem carta na mesa, não precisa tracejado nem
         flecha — as escolhidas sobrepõem a formação da mesa.
         O tracejado (que acende ao encostar, v91) fica só na
         abertura, sem formação na mesa. */
      : (view.active ? ''
        : '<div class="escolhidas-vazio" aria-hidden="true">' +
          (ativaInsuperavel(view) ? '' : '↑') + '</div>');
    /* Jogar ao lado das cartas escolhidas (não mais embaixo):
       fica claro que é pra jogar aquilo. Habilitado só quando a
       formação supera; demorando, pisca aos 10/20/30s e para —
       o relógio conta desde que a escolha ficou jogável, mudar a
       escolha reinicia, e o delay negativo faz o redesenho retomar
       a fase sem reiniciar nem repetir piscada. */
    var jogavel = minhaVez(view) && cartas.length && podeJogar(view);
    var assinatura = jogavel
      ? cartas.map(function (x) {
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
          : '') + ' aria-label="Jogar"><img class="botao-img" src="' +
        BOTAO_JOGAR_IMG + '" alt="" draggable="false"></button>'
      : '';
    return '<section class="escolhidas-wrap' +
      (view.active ? ' sobre-mesa' : '') + '" ' +
      'aria-label="Cartas escolhidas">' +
      '<div class="escolhidas">' + miolo + '</div>' +
      botaoJogar + '</section>';
  }
  /* geometria do leque da prévia: arco contido na tela — a carta
     da esquerda e a da direita nunca saem nem somem */
  function geometriaLeque(n) {
    var medida = medidaTelaAtual();
    return geometriaLequeMedida(n, medida.largura, medida.altura);
  }
  function posicaoLeque(i, n, selecionada) {
    var g = geometriaLeque(n), d = i - g.meio;
    var ang = d * g.passoAng;
    var sobe = (Math.abs(d) * Math.abs(d) * g.arco +
      (selecionada ? 20 : 0)) * g.escala;
    return 'translateX(calc(-50% + ' + (d * g.passo).toFixed(1) +
      'px)) translateY(' + (-sobe).toFixed(1) + 'px) rotate(' +
      ang.toFixed(1) + 'deg)' + (selecionada ? ' scale(1.04)' : '');
  }
  /* v79: o leque mostra só quem ainda está na mão — a
     escolhida da frente sai daqui e o leque fecha, sem
     parecer que existe outra carta igual embaixo */
  function lequeCartas(view) {
    if (replayTesteAtivo()) return view.you.dentro.slice();
    var frente = {};
    selecionadasFrente().forEach(function (s) {
      frente[s.uid] = true;
    });
    return view.you.dentro.filter(function (c) {
      return !frente[c.uid];
    });
  }
  function estaSelecionada(uid) {
    if (replayTesteAtivo()) return false;
    return ui.selecionadas.some(function (s) { return s.uid === uid; });
  }
  function voltouClasse(uid) {
    return (ui.voltouUid === uid || ui.voltouUids[uid]) &&
        Date.now() < ui.voltouAte ? ' voltou' : '';
  }
  function maoHtml(view) {
    var leque = lequeCartas(view);
    var cartas = leque.length
      ? leque.map(function (c, i) {
          var sel = estaSelecionada(c.uid);
          return cartaHtml(c, {
            classe: 'na-mao' + (sel ? ' selecionada-mao' : '') +
              (ui.voltandoUids[c.uid] ? ' aguardando-volta' : '') +
              voltouClasse(c.uid),
            extraAttrs: ' data-zona="dentro" style="transform:' +
              posicaoLeque(i, leque.length, sel) + ';z-index:' +
              ((sel ? 30 : 10) + i) + '"'
          });
        }).join('')
      : (view.you.dentro.length
          ? '' /* todas na frente: mão vazia, sem frase nova */
          : '<p class="mao-vazia no-leque">Nenhuma Pipoca ' +
            'dentro.</p>');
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
    return '<div class="mao-leque-wrap">' +
      '<div class="mao-leque">' + cartas +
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
     mão, com tudo atrás apagado. Ao passar (v50, prévia
     preview-voltar-carta aprovada): seta gordinha opaca pedindo
     pra arrastar pra cima a carta que volta; arrastando, ela
     fica levantada e aparece o botão VOLTAR ESTA CARTA DA
     PANELA — tocar nele conclui o passe (toque simples na
     carta só levanta, não conclui). A frase junto da seta tem
     contorno leve em cada letra (v52, prévia aprovada), sem
     bloco atrás. Curinga nunca volta:
     aparece apagado. Fora da vez, sem seta nem botão. */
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
    var voltandoUid = podeVoltar && elegiveis[ui.foraVoltandoUid]
      ? ui.foraVoltandoUid : null;
    var dica = podeVoltar
      ? (voltandoUid ? '' : 'Escolha a carta que volta para a Panela')
      : 'Cartas fora da Panela';
    var cartas = fora.map(function (c, i) {
      var elegivel = !podeVoltar || elegiveis[c.uid];
      var voltando = c.uid === voltandoUid;
      var d = i - (fora.length - 1) / 2;
      var inicial = ui.foraAnimou
        ? 'transform:' + posicaoLeque(i, fora.length, false) +
          (voltando ? ' translateY(-46px)' : '')
        : 'transition:none;opacity:0;transform:translateX(calc(-50% + ' +
          (d * 10).toFixed(1) + 'px)) translateY(86px) rotate(' +
          (d * 3).toFixed(1) + 'deg) scale(.52)';
      return cartaHtml(c, {
        classe: 'fora-frente-carta' + (elegivel ? '' : ' inelegivel') +
          (podeVoltar && elegivel ? ' pode-voltar' : '') +
          (voltando ? ' voltando' : ''),
        acao: 'carta-fora',
        extraAttrs: ' style="' + inicial + ';z-index:' +
          (voltando ? 40 : 10 + i) +
          '" data-indice="' + i + '"'
      });
    }).join('');
    var setinha = podeVoltar && !voltandoUid
      ? '<div class="fora-setinha" aria-hidden="true">' +
        '<svg class="seta" viewBox="0 0 24 28" fill="none" ' +
        'stroke="currentColor" stroke-width="5.4" ' +
        'stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M12 25V4M4.5 11.5 12 4l7.5 7.5"/></svg>' +
        '<span class="frase-setinha">arraste pra cima</span></div>'
      : '';
    var botaoVoltar = voltandoUid
      ? '<button type="button" class="botao-voltar-carta" ' +
        'data-action="voltar-carta-fora" data-uid="' +
        esc(voltandoUid) + '">VOLTAR ESTA CARTA DA PANELA</button>'
      : '';
    return '<div class="fora-frente aberta" data-action="fechar-fora" ' +
      'role="dialog" aria-label="Cartas de fora da Panela">' +
      '<div class="fora-frente-dica">' + dica + '</div>' +
      setinha + botaoVoltar +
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
     desiste, tocar fora volta. Na sua vez, sem texto explicativo
     do movimento embaixo da carta (v64, pedido dele — o gesto
     já se aprende no Como mexer na tela); o espaço em branco
     mantém o nó de texto pra dica dinâmica do arrasto. */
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
        ? ' '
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
        (souVencedor && !replayTesteAtivo()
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
        (replayTesteAtivo() ? ''
          : '<button type="button" class="botao grande" ' +
            'data-action="nova-partida">Nova partida</button>') +
        '</section>';
    }
    return '';
  }
  /* Só o essencial: nada de "Supere..." / "Escolha até 3" /
     "pode jogar" — a carta no centro e o botão Jogar já dizem.
     Fica só o aviso que explica por que NÃO dá pra jogar. O <p>
     vazio mantém a altura, pra mesa não pular quando o aviso vem. */
  function statusHtml(view) {
    if (replayTesteAtivo() || !minhaVez(view)) {
      return '<p class="acoes-dica"></p>';
    }
    var f = selecaoFormacao(view);
    var ativa = formacaoAtiva(view);
    /* montando a formação (v67): com 1–2 cartas escolhidas e
       ainda podendo subir outra, nada de aviso de que não
       supera / não é formação — ele pode estar a caminho de
       uma trinca (ex.: declarar 15 na carta de Nível 3 contra
       par de 16 e depois subir os outros dois 15). O aviso
       só sai com a seleção completa: 3 cartas ou todas as
       de dentro. */
    var frente = selecionadasFrente();
    var selecaoCompleta = frente.length >= 3 ||
      frente.length >= view.you.dentro.length;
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
    } else if (selecaoCompleta && frente.length && !f &&
        !frente.some(function (s) {
          return s.declared == null;
        })) {
      /* falta declarar/confirmar não é frase daqui: o popup
         de declarar uma por uma já mostra isso */
      dica = '<span class="fraco">Isso não é uma formação</span>';
    } else if (selecaoCompleta && f && !ativa && view.escalada &&
        f.qtd > 1 && !selecaoEsvazia(view)) {
      dica = 'Com Escalada, quem abre a disputa começa com ' +
        'uma carta só.';
    } else if (selecaoCompleta && f && ativa &&
        !superaFormacao(f, ativa, view.escalada,
          selecaoEsvazia(view))) {
      dica = view.escalada && compareFormation(f, ativa) > 0
        ? 'Com Escalada, não pula de uma pra três cartas: ' +
          'mesma quantidade ou uma a mais.'
        : '<span class="fraco">' + esc(formacaoTexto(f)) +
          ' não supera o ' +
          esc(formacaoTexto(ativa).toLowerCase()) + '</span>';
    }
    return '<p class="acoes-dica">' + dica + '</p>';
  }
  /* Jogar fica ao lado das escolhidas; Passar fica no topo,
     na linha da rodada/vez (linhaVezHtml) */
  /* Aviso de vez como no Sea Salt & Paper (v42, pedido dele):
     ao CHEGAR a vez, sonzinho de dois toques subindo + vibração
     curta e a borda da tela piscando DUAS vezes (1,6s) — não é
     borda permanente (a permanente saiu na v20 por não acertar
     a tela). O navegador só libera som depois de um toque na
     página: o contexto destrava no primeiro toque; bloqueado, a
     borda pisca mesmo assim. Redesenho dentro da mesma vez não
     repete: só a transição fora-da-vez -> minha vez anuncia. */
  var audioCtx = null;
  function unlockAudio() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) { /* sem som neste navegador */ }
  }
  document.addEventListener('pointerdown', unlockAudio);
  function tocarSomDaVez() {
    try {
      if (navigator.vibrate) navigator.vibrate([90, 70, 90]);
    } catch (e) { /* sem vibração */ }
    try {
      unlockAudio();
      if (!audioCtx || audioCtx.state !== 'running') return;
      var t0 = audioCtx.currentTime + 0.02;
      [880, 1318.5].forEach(function (freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        var start = t0 + i * 0.22;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.35);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(start); osc.stop(start + 0.4);
      });
    } catch (e) { /* som é bônus; a borda pisca mesmo assim */ }
  }
  /* Sons do fim da rodada (v60, pedido dele): quem ganhou ouve
     fanfarra subindo (dó-mi-sol-dó, com estalinhos de pipoca);
     quem perdeu ouve três notas descendo. Só na TRANSIÇÃO
     jogando -> fim da rodada/partida, uma vez por rodada:
     redesenho, reconexão ou abrir já no fim não repete. O
     contexto destrava no primeiro toque (unlockAudio); sem som
     liberado, vibra do mesmo jeito onde o aparelho permite. */
  function tocarNotas(notas, tipo, volume) {
    unlockAudio();
    if (!audioCtx || audioCtx.state !== 'running') return;
    var t0 = audioCtx.currentTime + 0.02;
    notas.forEach(function (nota) {
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      osc.type = tipo;
      osc.frequency.setValueAtTime(nota[0], t0 + nota[1]);
      if (nota[3]) {
        osc.frequency.exponentialRampToValueAtTime(
          nota[3], t0 + nota[1] + nota[2]);
      }
      gain.gain.setValueAtTime(0.0001, t0 + nota[1]);
      gain.gain.exponentialRampToValueAtTime(
        volume, t0 + nota[1] + 0.03);
      gain.gain.exponentialRampToValueAtTime(
        0.0001, t0 + nota[1] + nota[2]);
      osc.connect(gain); gain.connect(audioCtx.destination);
      osc.start(t0 + nota[1]); osc.stop(t0 + nota[1] + nota[2] + 0.05);
    });
  }
  function tocarSomFimRodada(ganhou) {
    try {
      if (navigator.vibrate) {
        navigator.vibrate(ganhou ? [80, 60, 80, 60, 160] : [180]);
      }
    } catch (e) { /* sem vibração */ }
    try {
      if (ganhou) {
        tocarNotas([
          [523.25, 0, 0.22], [659.25, 0.14, 0.22],
          [783.99, 0.28, 0.26], [1046.5, 0.42, 0.55],
          [1318.5, 0.42, 0.55], [1568, 0.56, 0.4]
        ], 'triangle', 0.2);
      } else {
        tocarNotas([
          [392, 0, 0.3, 370], [329.63, 0.24, 0.3, 311],
          [261.63, 0.48, 0.55, 233]
        ], 'sine', 0.16);
      }
    } catch (e) { /* som é bônus */ }
  }
  function atualizarFimRodada() {
    var view = ui.view;
    var fase = view ? view.phase : null;
    var anterior = ui.faseAnterior;
    ui.faseAnterior = fase;
    if (!view || (fase !== 'roundEnd' && fase !== 'matchEnd')) return;
    var chave = fase + ':' + view.round + ':' + view.roundWinnerId;
    if (chave === ui.fimRodadaChave) return;
    ui.fimRodadaChave = chave;
    if (anterior !== 'playing') return; // abriu/reconectou já no fim
    tocarSomFimRodada(view.roundWinnerId === view.youId);
  }
  function piscarBordaDaVez() {
    var el = document.getElementById('brilho-vez');
    if (!el) {
      el = document.createElement('div');
      el.id = 'brilho-vez';
      el.className = 'brilho-vez';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    el.classList.remove('brilhando');
    void el.offsetWidth; // reinicia a animação
    el.classList.add('brilhando');
  }
  function atualizarVez() {
    if (replayTesteAtivo() || maoInicialAtiva()) return;
    var ativa = !!(ui.role && ui.view && minhaVez(ui.view));
    if (ativa === ui.vezAtiva) return;
    ui.vezAtiva = ativa;
    ui.vezDesde = ativa ? Date.now() : 0;
    if (ativa) {
      piscarBordaDaVez();
      tocarSomDaVez();
    }
  }
  function renderGame() {
    document.body.classList.remove('na-inicio');
    document.body.classList.add('na-mesa');
    ultimaMedidaMesa = chaveMedidaTela(ajustarTelaVisivel());
    var view = ui.view;
    normalizarSelecao(view);
    prepararInsuperavel(view);
    atualizarFimRodada();
    atualizarVez();
    $app.innerHTML =
      '<section class="mesa">' +
      linhaVezHtml(view) +
      formacaoAtivaHtml(view) +
      fimHtml(view) +
      escolhidasHtml(view) +
      statusHtml(view) +
      maoHtml(view) +
      '</section>' +
      foraFrenteHtml(view) +
      evidenciaHtml(view);
    animarAberturaFora();
    animarEvidencia();
    aplicarMaoInicial();
  }
  function render() {
    if (ui.vencedorEl &&
        (!ui.view || ui.view.phase !== 'matchEnd')) {
      fecharVencedor();
    }
    atualizarFimRodada();
    atualizarVez();
    /* não redesenha no meio de um arrasto (ação remota/presença):
       o gesto termina e o próximo render mostra o estado novo */
    if (typeof arrasto !== 'undefined' &&
        (arrasto || arrastoEv || arrastoEsc || arrastoFora)) {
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
    var rodada = document.getElementById('rodada-cabecalho');
    var naMesa = !!(ui.role && ui.view && ui.view.phase !== 'lobby');
    /* v51: Rodada dentinho abaixo do cabeçalho (só na mesa) */
    if (rodada) {
      rodada.textContent = naMesa ? 'Rodada ' + ui.view.round : '';
      rodada.classList.toggle('oculta', !naMesa);
    }
    /* no teste não há convite (sem rede/código); no lugar, o
       botãozinho repartido nas cores dos jogadores troca a tela */
    if (convite) {
      convite.classList.toggle('oculta', !naMesa || !!ui.teste);
    }
    var testeBtn = document.getElementById('teste-botao');
    if (testeBtn) {
      var mostrarTeste = !!(ui.teste && naMesa);
      testeBtn.classList.toggle('oculta', !mostrarTeste);
      if (mostrarTeste) {
        var jogadores = ui.view.players;
        testeBtn.style.background = 'conic-gradient(' +
          jogadores.map(function (p, i) {
            return playerColorInfo(p.color).hex + ' ' +
              (i * 100 / jogadores.length) + '% ' +
              ((i + 1) * 100 / jogadores.length) + '%';
          }).join(', ') + ')';
      }
    }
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
  /* v54: Placar redesenhado (prévia preview-placar aprovada):
     estrelas grandes ☆☆/★☆, "x de 2", quantas rodadas cada um
     venceu, quanto falta pra vencer a partida e o histórico
     rodada a rodada — tudo com os dados reais da partida. */
  function abrirPlacar() {
    var view = ui.view;
    if (!view) return;
    var maior = view.players.reduce(function (m, p) {
      return Math.max(m, p.wins || 0);
    }, 0);
    var linhas = view.players.map(function (p) {
      var wins = Math.min(p.wins || 0, 2);
      var slots = '';
      for (var i = 0; i < 2; i++) {
        slots += i < wins
          ? '<span class="estrela-cheia">★</span>'
          : '<span class="estrela-vazia">☆</span>';
      }
      var vitorias = wins === 0 ? 'Nenhuma rodada vencida ainda'
        : wins === 1 ? '1 rodada vencida' : '2 rodadas vencidas';
      var falta = wins >= 2 ? 'Venceu a partida'
        : wins === 1 ? 'Falta só 1 pra vencer a partida'
        : 'Faltam 2 pra vencer a partida';
      return '<div class="placar-jogador' +
        (maior > 0 && wins === maior ? ' lider' : '') + '">' +
        colorDotHtml(p, view) +
        '<div class="placar-quem">' +
        '<div class="placar-nome">' + nomeDeHtml(p) +
        (p.id === view.youId
          ? ' <span class="placar-voce">(você)</span>' : '') +
        (p.isCurrent ? ' <span class="vez-marca">vez</span>' : '') +
        (p.connected ? ''
          : ' <span class="desconectado">desconectado</span>') +
        '</div>' +
        '<div class="placar-vitorias">' + vitorias + '</div>' +
        '<span class="placar-falta">' + falta + '</span></div>' +
        '<div class="placar-estrelas" aria-label="' + wins +
        ' de 2 estrelas"><div class="placar-slots">' + slots +
        '</div><div class="placar-de2">' + wins + ' de 2</div></div>' +
        '</div>';
    }).join('');
    /* histórico: entradas reais; partida começada antes da v54
       não tem roundHistory — reconstrói o que dá pra saber
       (rodadas anteriores de quem tem todas as vitórias) e o
       resto vira uma linha resumida, sem inventar ordem. */
    var historico = (view.roundHistory || []).slice()
      .sort(function (a, b) { return a.round - b.round; });
    var concluidas = view.phase === 'playing'
      ? view.round - 1 : view.round;
    var faltando = concluidas - historico.length;
    var extras = [];
    if (faltando > 0) {
      var restantes = view.players.map(function (p) {
        var registradas = historico.filter(function (h) {
          return h.winnerId === p.id;
        }).length;
        return { p: p, n: (p.wins || 0) - registradas };
      }).filter(function (r) { return r.n > 0; });
      var totalRestante = restantes.reduce(function (s, r) {
        return s + r.n;
      }, 0);
      if (restantes.length === 1 && totalRestante === faltando) {
        var conhecidas = {};
        historico.forEach(function (h) { conhecidas[h.round] = true; });
        for (var r = 1; r <= concluidas; r++) {
          if (!conhecidas[r]) {
            historico.push({ round: r,
              winnerId: restantes[0].p.id });
          }
        }
        historico.sort(function (a, b) { return a.round - b.round; });
      } else if (restantes.length) {
        extras.push('Rodadas anteriores: ' + restantes.map(
          function (x) {
            return '<b>' + nomeDeHtml(x.p) + '</b> ★' +
              (x.n > 1 ? ' ×' + x.n : '');
          }).join(' · '));
      }
    }
    var histLinhas = historico.map(function (h) {
      return 'Rodada ' + h.round + ': <b>' +
        nomeIdHtml(view, h.winnerId) + ' venceu</b> ' +
        '<span class="estrela">★</span>';
    }).concat(extras);
    if (view.phase === 'playing') {
      histLinhas.push('Rodada ' + view.round + ': em andamento…');
    }
    openModal('<div class="placar-novo"><h2>Placar</h2>' +
      '<p class="placar-sub">Vence a partida quem ganhar ' +
      '<b>2 rodadas</b> — cada vitória vira uma estrela ★ ' +
      'na Panela.</p>' + linhas +
      (histLinhas.length
        ? '<div class="placar-historico">' +
          histLinhas.join('<br>') + '</div>' : '') +
      '<button class="botao fantasma placar-fechar" ' +
      'data-action="fechar-modal">Fechar</button></div>',
      'modal-placar');
  }
  function abrirMenuJogo() {
    if (!ui.role || !ui.view) { abrirRegras(); return; }
    openModal('<h2>Pipoca</h2>' +
      (ui.view.escalada
        ? '<p class="escalada-selo">Escalada ligada</p>' : '') +
      '<button class="botao" data-action="regras">Como jogar</button>' +
      '<button class="botao" data-action="ver-video">Ver o vídeo</button>' +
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
    ui.foraVoltandoUid = null;
    render();
  }
  function fecharFora() {
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.foraVoltandoUid = null;
    render();
  }
  /* toque simples na carta de fora ao passar só levanta ela
     (mostra o botão de voltar); tocar de novo abaixa. Quem
     conclui o passe é o botão VOLTAR ESTA CARTA DA PANELA. */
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
    ui.foraVoltandoUid = ui.foraVoltandoUid === uid ? null : uid;
    render();
  }
  function confirmarVoltarFora(uid) {
    var view = ui.view;
    if (!view || !ui.foraAberta || ui.foraModo !== 'passar' ||
        !minhaVez(view)) return;
    var opcoes = view.passOptions || { tipo: 'nada', uids: [] };
    if (opcoes.tipo !== 'volta' || opcoes.uids.indexOf(uid) === -1) {
      return; // curinga nunca volta
    }
    ui.foraAberta = false;
    ui.foraModo = 'ver';
    ui.foraVoltandoUid = null;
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
    cancelarReplayTeste();
    var eraTeste = !!ui.teste;
    var convitePendente = ui.pendingInvite;
    ui.retomandoSalva = false;
    /* sair do teste não apaga a marca de retomar a partida
       salva de verdade nem o convite pendente */
    if (!eraTeste) {
      try { localStorage.removeItem('pipoca-retomar-v1'); }
      catch (e) { /* ok */ }
    }
    ui.teste = null;
    ui.testeConfig = null;
    cancelCodeLookup();
    if (ui.buscaCodigo) ui.buscaCodigo.cancelada = true;
    stopRelay();
    ui.role = null; ui.view = null; ui.myId = null; ui.state = null;
    ui.peer = null;
    ui.pendingInvite = eraTeste ? convitePendente : null;
    ui.codigoDigitado = '';
    ui.selecionadas = []; ui.evidenciaUid = null;
    ui.declararConfirmadas = {}; ui.declararAtualUid = null;
    ui.declararMexeu = false; ui.declararReabertaSemMudar = false;
    limparTimerDeclarar();
    ui.faseAnterior = null; ui.fimRodadaChave = '';
    ui.foraAberta = false; ui.foraModo = 'ver';
    ui.foraVoltandoUid = null; ui.animando = false;
    limparVoltou();
    ui.placarVisivel = false;
    ui.insuperavelChave = ''; ui.insuperavelAte = 0;
    ui.insuperavelAbriu = '';
    ui.qrAberto = false;
    fecharVencedor();
    ui.ultimoEventoSeq = -1;
    if (!eraTeste) limparHashConvite();
    closeModal();
    renderHome();
    if (!eraTeste) verificarAtualizacao(true);
  }
  function confirmarSair() {
    var naSala = ui.view && ui.view.phase === 'lobby';
    openModal('<h2>Sair da sala?</h2>' +
      (ui.teste ? '' : '<p class="legenda">' + (naSala
        ? 'Você sai da sala e os outros continuam nela. Pode entrar ' +
          'em outra sala ou criar a sua.'
        : 'Você volta à tela inicial e os outros continuam a ' +
          'partida. Se for a sua vez, ela espera você voltar pelo ' +
          'mesmo código.') + '</p>') +
      '<button class="botao alerta" data-action="confirmar-sair">' +
      'Sair</button>' +
      '<button class="botao fantasma" data-action="fechar-modal">' +
      'Ficar</button>');
  }
  function sairDaSala() {
    if (ui.teste) { voltarAoInicio(); return; }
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
  function escolherCarta(uid, avisar, frente) {
    var view = ui.view;
    if (!view || view.phase !== 'playing' ||
        ativaInsuperavel(view)) {
      return false;
    }
    var existente = ui.selecionadas.filter(function (s) {
      return s.uid === uid;
    })[0];
    if (existente) {
      if (frente) existente.frente = true;
      return !!frente;
    }
    if (ui.selecionadas.length >= 3) {
      if (avisar !== false) toast('No máximo 3 cartas');
      return false;
    }
    var carta = view.you.dentro.filter(function (c) {
      return c.uid === uid;
    })[0];
    if (!carta) return false;
    ui.selecionadas.push({ uid: uid, declared: fixedValue(carta),
      frente: !!frente });
    limparVoltou();
    return true;
  }
  function cloneVoando(el) {
    var de = retanguloCarta(el);
    var clone = el.cloneNode(true);
    removerSeloVale(clone);
    clone.classList.remove('arrastando', 'vai-escolher',
      'vai-desistir', 'vai-voltar');
    clone.classList.add('voando');
    clone.removeAttribute('data-action');
    clone.style.cssText = 'position:fixed;margin:0;left:' +
      de.left + 'px;top:' + de.top +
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
  function fecharEvidencia(escolher, ordemDestino) {
    var uid = ui.evidenciaUid;
    var flutuante = document.querySelector('.carta.em-evidencia');
    if (!uid || !flutuante) { ui.evidenciaUid = null; render(); return; }
    if (escolher && (!minhaVez(ui.view) ||
        (ui.selecionadas.length >= 3 && !estaSelecionada(uid)))) {
      if (ui.selecionadas.length >= 3 && !estaSelecionada(uid)) {
        toast('No máximo 3 cartas');
      }
      escolher = false;
    }
    var v = cloneVoando(flutuante);
    if (escolher) v.clone.classList.add('selecionada');
    ui.evidenciaUid = null;
    ui.animando = true;
    if (escolher) escolherCarta(uid, true, true);
    /* v87: ampliada reposicionada de lado desce na vaga nova */
    if (!escolher && ordemDestino) aplicarOrdemLeque(ordemDestino);
    else render();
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
    aplicarOrdemLeque(leque);
  }
  /* aplica uma ordem nova das vagas visíveis do leque (uma carta
     ou o grupo selecionado, v80) pelo motor, como sempre */
  function aplicarOrdemLeque(leque) {
    var view = ui.view;
    if (!view || !view.you) return;
    if (leque.length !== lequeCartas(view).length) { render(); return; }
    /* escolhidas da frente não estão no leque, mas guardam o
       lugar delas na mão: reordenar mexe só nas vagas visíveis */
    var frente = {};
    selecionadasFrente().forEach(function (s) {
      frente[s.uid] = true;
    });
    var vaga = 0;
    var ordem = view.you.dentro.map(function (c) {
      return frente[c.uid] ? c.uid : leque[vaga++];
    });
    var atual = view.you.dentro.map(function (c) { return c.uid; });
    if (ordem.join(',') === atual.join(',')) { render(); return; }
    doAction({ type: 'reorder', dentro: ordem });
  }
  /* v87: abertura de inserção — as cartas que ficam na mão
     abrem espaço animadas e um tracejado por carta do grupo
     marca a vaga onde ele desce ao soltar. Serve pro grupo da
     mão, pra carta em evidência e pro grupo voltando da frente
     (aí nFinal já conta as que voltam). */
  function desenharAbertura(holder, grupo, ordem, nFinal) {
    var leque = lequeCartas(ui.view);
    var noGrupo = {};
    (grupo || []).forEach(function (uid) { noGrupo[uid] = true; });
    var filhos = document.querySelectorAll('.mao-leque .carta.na-mao');
    leque.forEach(function (c, j) {
      if (noGrupo[c.uid] || !filhos[j]) return;
      var vaga = ordem.indexOf(c.uid);
      if (vaga === -1) return;
      var sel = estaSelecionada(c.uid);
      filhos[j].style.transform = posicaoLeque(vaga, nFinal, sel);
      filhos[j].style.zIndex = (sel ? 30 : 10) + vaga;
    });
    var caixa = document.querySelector('.mao-leque');
    holder.contornos = holder.contornos || [];
    while (holder.contornos.length > grupo.length) {
      holder.contornos.pop().remove();
    }
    grupo.forEach(function (uid, i) {
      if (!holder.contornos[i] && caixa) {
        var c = document.createElement('div');
        c.className = 'contorno-destino';
        c.setAttribute('aria-hidden', 'true');
        caixa.appendChild(c);
        holder.contornos[i] = c;
      }
      if (holder.contornos[i]) {
        holder.contornos[i].style.transform =
          posicaoLeque(ordem.indexOf(uid), nFinal, false);
      }
    });
    var wrap = document.querySelector('.mao-leque-wrap');
    if (wrap) wrap.classList.add('recebendo-grupo');
  }
  function restaurarAbertura(holder) {
    limparContornosGrupo(holder);
    var wrap = document.querySelector('.mao-leque-wrap');
    if (wrap) wrap.classList.remove('recebendo-grupo');
    var leque = lequeCartas(ui.view);
    var filhos = document.querySelectorAll('.mao-leque .carta.na-mao');
    leque.forEach(function (c, j) {
      if (!filhos[j]) return;
      filhos[j].style.visibility = '';
      var sel = estaSelecionada(c.uid);
      filhos[j].style.transform =
        posicaoLeque(j, leque.length, sel);
      filhos[j].style.zIndex = (sel ? 30 : 10) + j;
    });
  }
  /* v88: sem círculo demarcando onde soltar pra jogar */
  function voarClonesParaLeque(voos) {
    if (!voos.length) { render(); return; }
    ui.animando = true;
    voos.forEach(function (v) {
      voarClone(v.clone, elDoLeque(v.uid));
    });
  }

  function jogarSelecao() {
    if (!podeJogar(ui.view)) return false;
    var cartas = selecionadasFrente().map(function (s) {
      return { uid: s.uid, declared: s.declared };
    });
    ui.selecionadas = [];
    ui.evidenciaUid = null;
    limparVoltou();
    doAction({ type: 'play', cards: cartas });
    return true;
  }
  /* arrastar no leque (v89): selecionar é só
     tocando numa carta de cada vez (até 3, também esperando) —
     deslizar sobre a mão não seleciona nada. A selecionada sobe
     com brilho nas bordas e continua na mão. Arrastar pra cima
     leva as selecionadas juntas e, soltando em cima na sua vez,
     elas viram a opção na frente e somem da mão — sem duplicar
     e sem círculo demarcando onde soltar; soltando antes ou
     esperando, voltam pra mão mantendo a seleção. Reposicionar:
     puxar pra baixo pega — não selecionada pega só ela, em
     qualquer ponto; selecionada pega o grupo junto. Arrastar de
     lado uma selecionada continua valendo. As cartas acompanham
     o dedo pra baixo, saindo em parte da tela sem tapar a mão,
     com o contorno tracejado de destino de cada uma visível na
     fileira; as outras abrem espaço e, ao soltar, a seleção é
     liberada — descem sem brilho na nova posição, jogando ou
     esperando. Tocar numa NÃO selecionada e já arrastar de
     lado, sem soltar nem segurar parada, reposiciona ela
     sozinha na hora (v89); segurar parada e arrastar de lado
     continua reordenando com o contorno vazio. */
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
      var sel = estaSelecionada(leque[j].uid);
      filhos[j].style.transform = posicaoLeque(slot, n, sel);
      filhos[j].style.zIndex = (sel ? 30 : 10) + slot;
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
    elevarMaoArrasto(modo === 'escolher');
    var leque = lequeCartas(ui.view);
    var filhos = document.querySelectorAll('.mao-leque .carta.na-mao');
    if (modo === 'escolher') {
      if (a.contorno) { a.contorno.remove(); a.contorno = null; }
      leque.forEach(function (c, j) {
        if (j === a.indice || !filhos[j]) return;
        var sel = estaSelecionada(c.uid);
        filhos[j].style.transform =
          posicaoLeque(j, leque.length, sel);
        filhos[j].style.zIndex = (sel ? 30 : 10) + j;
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
  function indiceDoLequeNaPosicao(x) {
    var n = lequeCartas(ui.view).length;
    var g = geometriaLeque(n);
    var wrap = document.querySelector('.mao-leque-wrap');
    if (!wrap || !g.passo) return arrasto ? arrasto.indice : 0;
    var r = wrap.getBoundingClientRect();
    var alvo = Math.round(g.meio +
      (x - (r.left + r.width / 2)) / g.passo);
    return Math.max(0, Math.min(n - 1, alvo));
  }
  /* v97: enquanto segura arrastando pra cima (uma ou duas pra
     juntar às que já estão na frente), as cartas ficam na
     frente de todas lá em cima; soltando, a mão volta ao
     nível de sempre e elas se posicionam junto das demais */
  function elevarMaoArrasto(elevada) {
    var wrap = document.querySelector('.mao-leque-wrap');
    if (wrap) wrap.classList.toggle('arrastando-frente', !!elevada);
  }
  function prepararArrastoConjunto(a, grupo) {
    var leque = lequeCartas(ui.view);
    var uids = grupo || selecionadasMao().map(function (s) {
      return s.uid;
    });
    a.conjunto = uids.map(function (uid) {
      var s = { uid: uid };
      var el = elDoLeque(s.uid);
      if (!el) return null;
      el.classList.add('selecionada-mao');
      var i = leque.map(function (c) { return c.uid; })
        .indexOf(s.uid);
      return { uid: s.uid, el: el,
        base: posicaoLeque(i, leque.length, true) };
    }).filter(Boolean);
    a.conjunto.forEach(function (item, i) {
      item.el.style.transition = 'none';
      item.el.style.zIndex = 80 + i;
    });
  }
  function selecionadasMao() {
    return ui.selecionadas.filter(function (s) { return !s.frente; });
  }
  /* v80: começa o reposicionar do grupo selecionado — as
     selecionadas da mão (1 a 3) andam juntas com o dedo; as
     escolhidas da frente não entram nem são apagadas */
  function prepararArrastoGrupo(a, grupo) {
    var leque = lequeCartas(ui.view).map(function (c) {
      return c.uid;
    });
    var naMao = {};
    (grupo || selecionadasMao().map(function (s) {
      return s.uid;
    })).forEach(function (uid) { naMao[uid] = true; });
    a.grupo = leque.filter(function (uid) { return naMao[uid]; });
    a.modo = 'reposicionar';
    prepararArrastoConjunto(a, a.grupo);
    desenharReposicionarGrupo(a);
  }
  function limparContornosGrupo(a) {
    (a.contornos || []).forEach(function (c) { c.remove(); });
    a.contornos = [];
  }
  function desenharReposicionarGrupo(a) {
    var leque = lequeCartas(ui.view);
    var n = leque.length;
    var passo = geometriaLeque(n).passo;
    var ordem = ordemReposicionarGrupo(
      leque.map(function (c) { return c.uid; }), a.grupo, a.mx, passo);
    a.ordemPrevia = ordem;
    desenharAbertura(a, a.grupo, ordem, n);
    (a.conjunto || []).forEach(function (item) {
      /* v112: nunca desce pra baixo da Panela — puxar pra
         baixo só levanta a carta um pouco (antes descia até
         165px e ele tinha que arrastar de lá de baixo) */
      item.el.style.transform = 'translate(' + a.mx + 'px,' +
        Math.max(-30, Math.min(36, a.my)) + 'px) ' + item.base;
    });
  }
  /* reposicionando e o dedo sobe de vez: vira arrastar o
     conjunto pra cima (as outras voltam pras vagas de sempre) */
  function grupoParaConjunto(a) {
    restaurarAbertura(a);
    /* pegou uma só puxando pra baixo e subiu de vez: ela entra
       na seleção e sobe junto, como sempre; se não couber
       (3 já na frente), continua reposicionando */
    if (!estaSelecionada(a.uid) && !escolherCarta(a.uid, false)) {
      desenharReposicionarGrupo(a);
      return;
    }
    a.modo = 'conjunto';
    prepararArrastoConjunto(a);
    elevarMaoArrasto(true);
  }
  /* v91: área tracejada da frente acende (tom mais claro,
     brilho sutil) enquanto a carta arrastada encosta nela;
     afastou ou soltou, apaga. Só o brilho — sem frase. */
  function atualizarBrilhoFrente(els) {
    var area = document.querySelector('.escolhidas-vazio');
    if (!area) return;
    var r = area.getBoundingClientRect();
    var encosta = (els || []).some(function (el) {
      if (!el) return false;
      var c = el.getBoundingClientRect();
      return c.left < r.right && c.right > r.left &&
        c.top < r.bottom && c.bottom > r.top;
    });
    area.classList.toggle('acesa', encosta);
  }
  function apagarBrilhoFrente() {
    var area = document.querySelector('.escolhidas-vazio');
    if (area) area.classList.remove('acesa');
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
      x0: ev.clientX, y0: ev.clientY, x: ev.clientX,
      y: ev.clientY, dx: 0, dy: 0, mx: 0, my: 0,
      w: 0, h: 0, alvo: indice, ativo: false, modo: null,
      contorno: null, segurado: false, segurarTimer: null,
      ultimoIndice: indice, passouDoMaximo: false, conjunto: null,
      contornos: [], eraSelecionada: selecionadasMao().some(function (s) {
        return s.uid === uid;
      }),
      grupo: null, ordemPrevia: null, flick: false,
      pts: [{ x: ev.clientX, y: ev.clientY, t: performance.now() }] };
    /* segurar arma o reordenar de sempre; mexer antes de lado
       já reposiciona (v89), pra cima arrasta o conjunto */
    var a = arrasto;
    a.segurarTimer = setTimeout(function () {
      if (arrasto === a && !a.ativo) a.segurado = true;
    }, 280);
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoLeque);
    el.addEventListener('pointerup', soltarArrastoLeque);
    el.addEventListener('pointercancel', cancelarArrastoLeque);
  }
  function ativarArrastoUnico(a, ev) {
    var r = retanguloCarta(a.el);
    a.dx = ev.clientX - r.left;
    a.dy = ev.clientY - r.top;
    a.w = r.width; a.h = r.height;
    a.el.classList.add('arrastando');
    a.el.style.width = a.w + 'px';
    a.el.style.height = a.h + 'px';
    a.el.style.bottom = 'auto';
    a.el.style.transform = 'none';
    a.el.style.zIndex = 80;
    ativarModoArrasto(minhaVez(ui.view) &&
      !ativaInsuperavel(ui.view) && a.my < 0 &&
      -a.my > Math.abs(a.mx) * 0.55 ? 'escolher' : 'reordenar');
  }
  function iniciarConjunto(a) {
    /* pra cima com seleção (ou esperando): leva as selecionadas
       juntas; a segurada entra se couber */
    if (!estaSelecionada(a.uid) && !escolherCarta(a.uid, false)) {
      a.passouDoMaximo = true;
    }
    a.modo = 'conjunto';
    prepararArrastoConjunto(a);
    elevarMaoArrasto(true);
  }
  function moverArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    var a = arrasto;
    a.mx = ev.clientX - a.x0;
    a.my = ev.clientY - a.y0;
    a.x = ev.clientX; a.y = ev.clientY;
    a.pts.push({ x: ev.clientX, y: ev.clientY, t: performance.now() });
    if (a.pts.length > 8) a.pts.shift();
    /* v90: pra cima rápido/diagonal também pega (prévia) */
    var praCima = a.my < -18 && -a.my > Math.abs(a.mx) * 0.55;
    /* de lado reposiciona na hora, sem soltar (v89): numa
       selecionada o grupo junto; numa não selecionada, só ela
       — sem esperar segurar parada e sem selecionar as outras */
    var deLado = Math.abs(a.mx) > 14 &&
      Math.abs(a.mx) >= Math.abs(a.my) * 1.15;
    /* v86: puxar pra baixo é pegar pra reposicionar */
    var puxarBaixo = a.my > 16 && a.my > Math.abs(a.mx) * 0.6;
    if (!a.ativo) {
      if (Math.hypot(a.mx, a.my) < 10) return;
      a.ativo = true;
      clearTimeout(a.segurarTimer);
      if (a.segurado && !a.eraSelecionada) {
        ativarArrastoUnico(a, ev);
      } else if (puxarBaixo) {
        prepararArrastoGrupo(a, a.eraSelecionada ? null : [a.uid]);
      } else if (praCima &&
          (ui.selecionadas.length || !minhaVez(ui.view))) {
        iniciarConjunto(a);
      } else if (praCima &&
          minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
        ativarArrastoUnico(a, ev); /* uma só: escolhe como sempre */
      } else if (deLado) {
        prepararArrastoGrupo(a, a.eraSelecionada ? null : [a.uid]);
      } else {
        /* deslizar sobre a mão não seleciona nada — só toque,
           uma de cada vez; gesto sem destino espera */
        a.modo = 'espera';
      }
    } else if (a.modo === 'espera') {
      /* v90: gesto sem destino continua avaliando — subir
         converte mesmo na vez e sem nada selecionado */
      if (puxarBaixo) {
        prepararArrastoGrupo(a, a.eraSelecionada ? null : [a.uid]);
      } else if (praCima &&
          (ui.selecionadas.length || !minhaVez(ui.view))) {
        iniciarConjunto(a);
      } else if (praCima &&
          minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
        ativarArrastoUnico(a, ev);
      } else if (deLado) {
        prepararArrastoGrupo(a, a.eraSelecionada ? null : [a.uid]);
      }
    } else if (a.modo === 'reposicionar' && a.my < -45 &&
        -a.my > Math.abs(a.mx) * 0.55) {
      grupoParaConjunto(a); /* subiu de vez: leva juntas pra frente */
    } else if (a.modo === 'reordenar' && minhaVez(ui.view) &&
        !ativaInsuperavel(ui.view) &&
        a.my < -80 && -a.my > Math.abs(a.mx) * 1.2) {
      ativarModoArrasto('escolher');
    } else if (a.modo === 'escolher' && a.my > -80 &&
        Math.abs(a.mx) > 35 &&
        Math.abs(a.mx) >= Math.abs(a.my) * 0.8) {
      a.alvo = alvoDoArrasto(ev.clientX - a.dx + a.w / 2);
      ativarModoArrasto('reordenar');
    }
    ev.preventDefault();
    if (a.modo === 'reposicionar') {
      desenharReposicionarGrupo(a);
      return;
    }
    if (a.modo === 'conjunto') {
      /* erguido e deslocado de lado (sem ir pra frente): a mão
         abre espaço na vaga escolhida e soltar desce ali (v87);
         subindo de vez na vez, só a área da formação acende */
      var vaiFrente = a.my < -55 && minhaVez(ui.view) &&
        !ativaInsuperavel(ui.view);
      var grupoConjunto = selecionadasMao().map(function (sel) {
        return sel.uid;
      });
      a.grupo = grupoConjunto;
      if (!vaiFrente && Math.abs(a.mx) > 14 &&
          grupoConjunto.length) {
        var lequeConjunto = lequeCartas(ui.view);
        a.ordemPrevia = ordemReposicionarGrupo(
          lequeConjunto.map(function (c) { return c.uid; }),
          grupoConjunto, a.mx,
          geometriaLeque(lequeConjunto.length).passo);
        desenharAbertura(a, grupoConjunto, a.ordemPrevia,
          lequeConjunto.length);
      } else {
        a.ordemPrevia = null;
        restaurarAbertura(a);
      }
      (a.conjunto || []).forEach(function (item) {
        item.el.style.transform = 'translate(' + a.mx + 'px,' +
          Math.min(36, a.my) + 'px) ' + item.base;
      });
      atualizarBrilhoFrente((a.conjunto || []).map(
        function (item) { return item.el; }));
      return;
    }
    if (a.modo !== 'escolher' && a.modo !== 'reordenar') {
      apagarBrilhoFrente();
      return;
    }
    a.el.style.left = (ev.clientX - a.dx) + 'px';
    a.el.style.top = (ev.clientY - a.dy) + 'px';
    if (a.modo === 'escolher') {
      a.el.style.transform = 'rotate(' +
        Math.max(-6, Math.min(6, a.mx * 0.03)) + 'deg) scale(1.05)';
      a.el.classList.toggle('vai-escolher',
        a.my < -55 && (ui.selecionadas.length < 3 ||
          estaSelecionada(a.uid)));
      atualizarBrilhoFrente([a.el]);
      return;
    }
    apagarBrilhoFrente();
    a.el.style.transform = 'rotate(-2deg) scale(1.03)';
    var alvo = alvoDoArrasto(ev.clientX - a.dx + a.w / 2);
    if (alvo !== a.alvo) { a.alvo = alvo; desenharDestino(); }
  }
  function encerrarArrastoLeque(soltou) {
    apagarBrilhoFrente();
    elevarMaoArrasto(false);
    var a = arrasto;
    arrasto = null;
    clearTimeout(a.segurarTimer);
    a.el.removeEventListener('pointermove', moverArrastoLeque);
    a.el.removeEventListener('pointerup', soltarArrastoLeque);
    a.el.removeEventListener('pointercancel', cancelarArrastoLeque);
    ui.suppressClickUntil = Date.now() + 400;
    if (!a.ativo) {
      if (!soltou || a.segurado) return;
      if (estaSelecionada(a.uid)) {
        ui.selecionadas = ui.selecionadas.filter(function (s) {
          return s.uid !== a.uid;
        });
        render();
      } else {
        /* v88: toque seleciona na mão, uma de cada vez */
        escolherCarta(a.uid, true, false);
        render();
      }
      return;
    }
    if (a.modo === 'reposicionar') {
      /* v87: soltar grava a vaga do tracejado — as cartas
         descem voando pra nova posição e a seleção do grupo é
         liberada; cancelar mantém seleção e ordem */
      if (!soltou) { render(); return; }
      var ordemGrupo = a.ordemPrevia || ordemReposicionarGrupo(
        lequeCartas(ui.view).map(function (c) { return c.uid; }),
        a.grupo, a.mx,
        geometriaLeque(lequeCartas(ui.view).length).passo);
      var voosGrupo = (a.conjunto || []).map(function (item) {
        return { uid: item.uid, clone: cloneVoando(item.el).clone };
      });
      var noGrupo = {};
      (a.grupo || []).forEach(function (uid) { noGrupo[uid] = true; });
      ui.selecionadas = ui.selecionadas.filter(function (sel) {
        return !noGrupo[sel.uid];
      });
      aplicarOrdemLeque(ordemGrupo);
      voarClonesParaLeque(voosGrupo);
      return;
    }
    if (a.modo === 'espera') {
      render();
      if (a.passouDoMaximo) toast('No máximo 3 cartas');
      return;
    }
    if (a.modo === 'conjunto') {
      /* soltou em cima na sua vez: o conjunto vira a opção na
         frente e sai da mão (v79). Ergueu e deslocou de lado
         sem ir pra frente: desce na vaga escolhida e a seleção
         sai (v87). Sem deslocar, volta mantendo a seleção. */
      if (soltou && (a.my < -55 || a.flick) && minhaVez(ui.view) &&
          !ativaInsuperavel(ui.view)) {
        ui.selecionadas.forEach(function (sel) {
          sel.frente = true;
        });
        render();
      } else if (soltou && Math.abs(a.mx) > 14 &&
          (a.grupo || []).length) {
        var ordemConjunto = a.ordemPrevia ||
          ordemReposicionarGrupo(
            lequeCartas(ui.view).map(function (c) { return c.uid; }),
            a.grupo, a.mx,
            geometriaLeque(lequeCartas(ui.view).length).passo);
        var voosConjunto = (a.conjunto || []).map(function (item) {
          return { uid: item.uid,
            clone: cloneVoando(item.el).clone };
        });
        var noConjunto = {};
        a.grupo.forEach(function (uid) { noConjunto[uid] = true; });
        ui.selecionadas = ui.selecionadas.filter(function (sel) {
          return !noConjunto[sel.uid];
        });
        aplicarOrdemLeque(ordemConjunto);
        voarClonesParaLeque(voosConjunto);
      } else {
        render();
      }
      if (a.passouDoMaximo) toast('No máximo 3 cartas');
      return;
    }
    var escolher = soltou && a.modo === 'escolher' &&
      (a.my < -55 || a.flick) &&
      !ativaInsuperavel(ui.view) &&
      (ui.selecionadas.length < 3 || estaSelecionada(a.uid));
    if (soltou && a.modo === 'escolher' &&
        (a.my < -55 || a.flick) && !escolher) {
      toast('No máximo 3 cartas');
    }
    var v = cloneVoando(a.el);
    if (escolher) v.clone.classList.add('selecionada');
    ui.animando = true;
    if (escolher) {
      escolherCarta(a.uid, true, true);
      render();
      voarClone(v.clone, elEscolhida(a.uid));
    } else if (soltou && Math.abs(a.mx) > 14 &&
        alvoDoArrasto((a.x || a.x0 + a.mx) - a.dx + a.w / 2) !==
          a.indice) {
      /* erguida e deslocada de lado: a vaga solta prevalece,
         mesmo vindo do gesto de escolher (v87) */
      moverNaMao(a.uid,
        alvoDoArrasto((a.x || a.x0 + a.mx) - a.dx + a.w / 2));
      voarClone(v.clone, elDoLeque(a.uid));
    } else {
      render();
      voarClone(v.clone, elDoLeque(a.uid));
    }
  }
  function soltarArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    var a = arrasto;
    /* v90: a posição e a velocidade do soltar contam, não só
       o último move — flick rápido e curto pra cima também
       leva pra frente (prévia aprovada) */
    a.mx = ev.clientX - a.x0;
    a.my = ev.clientY - a.y0;
    a.x = ev.clientX; a.y = ev.clientY;
    a.pts.push({ x: ev.clientX, y: ev.clientY, t: performance.now() });
    var vy = 0, p = a.pts;
    for (var i = p.length - 1; i > 0; i--) {
      var dt = p[p.length - 1].t - p[i - 1].t;
      if (dt > 0 && dt <= 120) {
        vy = (p[p.length - 1].y - p[i - 1].y) / dt;
        break;
      }
    }
    a.flick = a.my < -24 && vy < -0.45 &&
      -a.my > Math.abs(a.mx) * 0.55;
    if (a.flick && a.modo === 'reposicionar') {
      grupoParaConjunto(a);
    } else if (a.flick && a.modo === 'espera') {
      if (ui.selecionadas.length || !minhaVez(ui.view)) {
        iniciarConjunto(a);
      } else if (minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
        ativarArrastoUnico(a, ev);
      }
    } else if (a.flick && a.modo === 'reordenar' &&
        minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
      ativarModoArrasto('escolher');
    }
    encerrarArrastoLeque(true);
  }
  function cancelarArrastoLeque(ev) {
    if (!arrasto || ev.pointerId !== arrasto.id) return;
    if (!arrasto.ativo) {
      clearTimeout(arrasto.segurarTimer);
      arrasto = null;
      return;
    }
    encerrarArrastoLeque(false);
  }

  /* arrastar a carta flutuante: pra cima escolhe, pra baixo desiste */
  var arrastoEv = null;
  function iniciarArrastoEvidencia(ev, el) {
    if (ui.animando || arrastoEv) return;
    if (ev.button != null && ev.button !== 0) return;
    ev.stopPropagation();
    arrastoEv = { el: el, uid: ui.evidenciaUid, id: ev.pointerId,
      x0: ev.clientX, y0: ev.clientY, dx: 0, dy: 0,
      contornos: [], ordemPrevia: null };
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
    a.el.style.transform = 'translate(' + a.dx + 'px,' +
      a.dy + 'px) rotate(' +
      Math.max(-6, Math.min(6, a.dx * 0.03)) + 'deg)';
    var pode = minhaVez(ui.view) && !ativaInsuperavel(ui.view);
    /* v87: em evidência também reposiciona — de lado (sem subir
       pra escolher) a mão abre espaço e o tracejado marca a vaga */
    var reposicionando = Math.abs(a.dx) > 14 && a.dy >= -45;
    a.el.classList.toggle('vai-escolher', pode && a.dy < -45);
    a.el.classList.toggle('vai-desistir',
      a.dy > 45 && !reposicionando);
    atualizarBrilhoFrente([a.el]);
    if (reposicionando) {
      var leque = lequeCartas(ui.view);
      a.ordemPrevia = ordemReposicionarGrupo(
        leque.map(function (c) { return c.uid; }), [a.uid], a.dx,
        geometriaLeque(leque.length).passo);
      desenharAbertura(a, [a.uid], a.ordemPrevia, leque.length);
      var original = elDoLeque(a.uid);
      if (original) original.style.visibility = 'hidden';
      dicaEvidencia(' ');
    } else {
      a.ordemPrevia = null;
      restaurarAbertura(a);
      if (pode && a.dy < -45) {
        dicaEvidencia('Solte para escolher esta carta');
      } else if (a.dy > 45) {
        dicaEvidencia('Solte para desistir dela');
      } else if (pode) {
        dicaEvidencia(' ');
      }
    }
  }
  function encerrarArrastoEvidencia() {
    apagarBrilhoFrente();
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
    else if (Math.abs(a.dx) > 14 && a.dy >= -45) {
      fecharEvidencia(false, a.ordemPrevia);
    } else if (a.dy > 55) fecharEvidencia(false);
    else {
      restaurarAbertura(a);
      a.el.classList.remove('vai-escolher', 'vai-desistir');
      a.el.style.transition =
        'transform .28s cubic-bezier(.22,1.2,.36,1)';
      a.el.style.transform = 'none';
      if (ui.renderPendente) { render(); return; }
      if (minhaVez(ui.view) && !ativaInsuperavel(ui.view)) {
        dicaEvidencia(' ');
      }
    }
  }
  function cancelarArrastoEvidencia(ev) {
    if (!arrastoEv || ev.pointerId !== arrastoEv.id) return;
    var a = encerrarArrastoEvidencia();
    restaurarAbertura(a);
    a.el.classList.remove('vai-escolher', 'vai-desistir');
    a.el.style.transition = 'transform .28s ease';
    a.el.style.transform = 'none';
  }

  /* carta escolhida lá em cima: tocar volta pra mão (v79,
     prévia aprovada; carta de declarar reabre a declaração),
     segurar UMA e arrastar pra baixo retira só ela, pra vaga
     escolhida da mão — as outras ficam na frente (v92,
     prévia aprovada; antes descia o grupo todo, v87) — e
     arrastar pra cima joga a formação da frente */
  var arrastoEsc = null;
  function tocarEscolhidaDeclarar(uidTocada) {
    var cartasDecl = cartasDeclararEscolhidas(ui.view);
    var tocadaItem = cartasDecl.filter(function (c) {
      return c.sel.uid === uidTocada;
    })[0];
    if (!tocadaItem || uidTocada === ui.declararAtualUid) return false;
    /* já declarada reabre SEM tempo pra sumir enquanto o
       valor não mudar (v71); com valor mas não confirmada,
       debounce curto confirma */
    var eraConfirmada = !!ui.declararConfirmadas[uidTocada] &&
      tocadaItem.sel.declared != null;
    if (ui.declararMexeu) {
      confirmarDeclaracaoAtual(uidTocada, false);
    }
    delete ui.declararConfirmadas[uidTocada];
    ui.declararAtualUid = uidTocada;
    ui.declararReabertaSemMudar = eraConfirmada;
    ui.declararMexeu = tocadaItem.sel.declared != null &&
      !eraConfirmada;
    limparTimerDeclarar();
    agendarConfirmarDeclaracao();
    ui.suppressClickUntil = Date.now() + 400;
    render();
    return true;
  }
  function iniciarArrastoEscolhida(ev, el) {
    if (!ui.view || !minhaVez(ui.view) || ui.animando ||
        ui.foraAberta || arrastoEsc) return;
    if (ev.button != null && ev.button !== 0) return;
    var uidTocada = el.getAttribute('data-uid');
    arrastoEsc = { uid: uidTocada, el: el,
      id: ev.pointerId, x0: ev.clientX, y0: ev.clientY,
      x: ev.clientX, y: ev.clientY, dx: 0, dy: 0,
      /* tocar noutra de declarar reabre — mas só no toque;
         arrastando pra baixo, retira só a segurada (v92) */
      declararTocada: cartasDeclararEscolhidas(ui.view).some(
        function (c) { return c.sel.uid === uidTocada; }) &&
        uidTocada !== ui.declararAtualUid,
      grupo: [uidTocada],
      contornos: [], ordemPrevia: null, sobreMao: false,
      conjunto: [{ uid: uidTocada, el: el,
        base: el.style.transform || '',
        z: el.style.zIndex || '' }] };
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoEscolhida);
    el.addEventListener('pointerup', soltarArrastoEscolhida);
    el.addEventListener('pointercancel', cancelarArrastoEscolhida);
  }
  function ordemRetornoFrente(a) {
    /* v92: ordem do leque visível + a que volta — as outras
       da frente guardam o lugar delas na mão e continuam lá
       em cima; só a segurada entra na vaga do dedo */
    var frente = {};
    selecionadasFrente().forEach(function (s) {
      frente[s.uid] = true;
    });
    var mao = ui.view.you.dentro.filter(function (c) {
      return !frente[c.uid] || c.uid === a.uid;
    }).map(function (c) { return c.uid; });
    var wrap = document.querySelector('.mao-leque-wrap');
    var centro = wrap
      ? wrap.getBoundingClientRect().left +
        wrap.getBoundingClientRect().width / 2
      : a.x0;
    return ordemInserirGrupo(mao, a.grupo, a.x - centro,
      geometriaLeque(mao.length).passo);
  }
  function moverArrastoEscolhida(ev) {
    if (!arrastoEsc || ev.pointerId !== arrastoEsc.id) return;
    var a = arrastoEsc;
    a.dx = ev.clientX - a.x0;
    a.dy = ev.clientY - a.y0;
    a.x = ev.clientX; a.y = ev.clientY;
    ev.preventDefault();
    (a.conjunto || [{ el: a.el, base: '' }]).forEach(
      function (item, i) {
        item.el.style.transition = 'none';
        item.el.style.zIndex = 70 + i;
        item.el.style.transform = 'translate(' +
          a.dx + 'px,' + a.dy + 'px) ' + item.base;
      });
    var maoWrap = document.querySelector('.mao-leque-wrap');
    var maoRect = maoWrap ? maoWrap.getBoundingClientRect() : null;
    a.sobreMao = !!(maoRect && ev.clientY >= maoRect.top - 24);
    var voltando = a.dy > 45 || a.sobreMao;
    var formWrap = document.querySelector('.escolhidas-wrap');
    var formRect = formWrap ? formWrap.getBoundingClientRect() : null;
    (a.conjunto || []).forEach(function (item) {
      item.el.classList.toggle('vai-voltar', voltando);
    });
    if (voltando) {
      /* mão abre espaço na vaga do dedo, tracejado por carta */
      a.ordemPrevia = ordemRetornoFrente(a);
      desenharAbertura(a, a.grupo, a.ordemPrevia,
        lequeCartas(ui.view).length + 1);
    } else {
      a.ordemPrevia = null;
      restaurarAbertura(a);
    }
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
    a.x = ev.clientX; a.y = ev.clientY;
    if (a.dy < -95 && jogarSelecao()) {
      return;
    } else if (Math.hypot(a.dx, a.dy) < 10) {
      /* toque: declarar reabre; senão só a tocada volta */
      if (a.declararTocada && tocarEscolhidaDeclarar(a.uid)) return;
      var v = cloneVoando(a.el);
      ui.selecionadas = ui.selecionadas.filter(function (s) {
        return s.uid !== a.uid;
      });
      ui.animando = true;
      render();
      voarClone(v.clone, elDoLeque(a.uid));
    } else if (a.dy > 55 || a.sobreMao) {
      /* v92: só a segurada volta, pra vaga escolhida — as
         outras da frente continuam lá em cima (JOGAR e
         declarar delas intactos) */
      var ordem = a.ordemPrevia || ordemRetornoFrente(a);
      var voos = [{ uid: a.uid, clone: cloneVoando(a.el).clone }];
      delete ui.declararConfirmadas[a.uid];
      if (ui.declararAtualUid === a.uid) {
        ui.declararAtualUid = null;
        ui.declararMexeu = false;
        ui.declararReabertaSemMudar = false;
        limparTimerDeclarar();
      }
      ui.selecionadas = ui.selecionadas.filter(function (s) {
        return s.uid !== a.uid;
      });
      aplicarOrdemLeque(ordem);
      voarClonesParaLeque(voos);
    } else {
      render();
    }
  }
  function cancelarArrastoEscolhida(ev) {
    if (!arrastoEsc || ev.pointerId !== arrastoEsc.id) return;
    encerrarArrastoEscolhida();
    render();
  }

  /* carta de fora ao passar (v50): arrastar pra cima levanta
     ela e mostra o botão VOLTAR ESTA CARTA DA PANELA; soltar
     antes do limiar volta pro leque. Toque simples (sem
     arrasto) cai no clique e só levanta, sem concluir. */
  var arrastoFora = null;
  function iniciarArrastoFora(ev, el) {
    if (!ui.view || !ui.foraAberta || ui.foraModo !== 'passar' ||
        !minhaVez(ui.view) || ui.animando || arrastoFora) return;
    if (ev.button != null && ev.button !== 0) return;
    var uid = el.getAttribute('data-uid');
    var opcoes = ui.view.passOptions || { tipo: 'nada', uids: [] };
    if (opcoes.tipo !== 'volta' || opcoes.uids.indexOf(uid) === -1) {
      return; // curinga nunca volta
    }
    ev.stopPropagation();
    var indice = Number(el.getAttribute('data-indice')) || 0;
    arrastoFora = { uid: uid, el: el, id: ev.pointerId,
      y0: ev.clientY, dy: 0, ativo: false,
      base: el.style.transform ||
        posicaoLeque(indice, ui.view.you.fora.length, false) };
    try { el.setPointerCapture(ev.pointerId); } catch (e) { /* ok */ }
    el.addEventListener('pointermove', moverArrastoFora);
    el.addEventListener('pointerup', soltarArrastoFora);
    el.addEventListener('pointercancel', cancelarArrastoFora);
  }
  function moverArrastoFora(ev) {
    if (!arrastoFora || ev.pointerId !== arrastoFora.id) return;
    var a = arrastoFora;
    a.dy = ev.clientY - a.y0;
    if (!a.ativo && Math.abs(a.dy) < 10) return;
    a.ativo = true;
    ev.preventDefault();
    a.el.style.transition = 'none';
    a.el.style.zIndex = 40;
    a.el.style.transform = a.base + ' translateY(' +
      Math.max(-70, Math.min(0, a.dy)) + 'px)';
  }
  function encerrarArrastoFora() {
    var a = arrastoFora;
    arrastoFora = null;
    a.el.removeEventListener('pointermove', moverArrastoFora);
    a.el.removeEventListener('pointerup', soltarArrastoFora);
    a.el.removeEventListener('pointercancel', cancelarArrastoFora);
    return a;
  }
  function soltarArrastoFora(ev) {
    if (!arrastoFora || ev.pointerId !== arrastoFora.id) return;
    var a = encerrarArrastoFora();
    if (!a.ativo) return; // toque simples: o clique levanta
    ui.suppressClickUntil = Date.now() + 400;
    ui.foraVoltandoUid = a.dy < -34 ? a.uid : null;
    render();
  }
  function cancelarArrastoFora(ev) {
    if (!arrastoFora || ev.pointerId !== arrastoFora.id) return;
    var a = encerrarArrastoFora();
    if (!a.ativo) return;
    ui.suppressClickUntil = Date.now() + 400;
    render();
  }

  document.addEventListener('pointerdown', function (ev) {
    if (!ev.target.closest) return;
    var foraEl = ev.target.closest(
      '.fora-frente-cartas .carta.fora-frente-carta.pode-voltar');
    if (foraEl) { iniciarArrastoFora(ev, foraEl); return; }
    var evEl = ev.target.closest('.carta.em-evidencia');
    if (evEl) { iniciarArrastoEvidencia(ev, evEl); return; }
    var escEl = ev.target.closest('.escolhidas .carta.escolhida');
    if (escEl) { iniciarArrastoEscolhida(ev, escEl); return; }
    var maoEl = ev.target.closest('.mao-leque .carta.na-mao');
    if (maoEl) iniciarArrastoLeque(ev, maoEl);
  });

  /* v48: segurar os botões desenhados (imagens) não abre o
     menu do iOS de compartilhar/salvar/copiar nem arrasta a
     imagem — junto do CSS (-webkit-touch-callout/user-select
     none, pointer-events none na imagem, draggable=false) */
  ['contextmenu', 'dragstart'].forEach(function (tipo) {
    document.addEventListener(tipo, function (ev) {
      if (ev.target.closest &&
          ev.target.closest('.botao.passar.topo, .botao.jogar.ao-lado, ' +
            '.botao-voltar-carta, .declarar-seta, .escalada-dentro')) {
        ev.preventDefault();
      }
    });
  });

  /* Um passo da setinha do curinga: sem valor, › começa em 1
     e ‹ em 16; trava em 1–16, sem dar a volta. Devolve 'ok'
     (mudou), 'limite' (já estava no 1/16) ou 'invalido'
     (fora da vez, carta não é curinga escolhido etc.). */
  function passoDeclararCuringa(uid, passo) {
    if (!ui.view || !minhaVez(ui.view) ||
        ativaInsuperavel(ui.view)) return 'invalido';
    var item = cartasDeclararEscolhidas(ui.view).filter(
      function (c) {
        return c.sel.uid === uid && nivelCarta(c.carta) === 4;
      })[0];
    if (!item) return 'invalido';
    var novo = item.sel.declared == null
      ? (passo > 0 ? 1 : 16)
      : Math.max(1, Math.min(16, item.sel.declared + passo));
    if (novo === item.sel.declared) return 'limite';
    item.sel.declared = novo;
    marcarMexeuDeclarar(uid);
    return 'ok';
  }

  /* Segurar a setinha repete (v53, pedido dele): dedo em cima
     e o número vai aumentando/diminuindo sozinho, acelerando;
     soltou, parou; no limite (1/16) para também. Durante o
     segurar NÃO redesenha a mesa inteira — só atualiza o
     número, o Jogar e o aviso no lugar — pra setinha não sair
     debaixo do dedo e o soltar ser percebido com certeza; o
     redesenho completo vem ao soltar. O clique que o navegador
     manda depois do soltar é suprimido pra não dar passo a
     mais. Toque rápido continua sendo um passo só, e teclado
     (Enter repetido) segue pelo clique. */
  var segurarSetaDeclarar = null;
  function atualizarDeclararNoLugar(el, uid) {
    var item = cartasDeclararEscolhidas(ui.view).filter(
      function (c) { return c.sel.uid === uid; })[0];
    if (!item) return;
    var linha = el.closest ? el.closest('.declarar-popup') : null;
    var valorEl = linha &&
      linha.querySelector('.declarar-valor-curinga');
    if (valorEl) {
      valorEl.textContent = item.sel.declared == null
        ? '?' : String(item.sel.declared);
    }
    if (item.sel.declared != null) {
      var escolhidas = document.querySelectorAll(
        '.escolhidas .carta.escolhida');
      var cartaEl = escolhidas[item.ordem];
      if (cartaEl) {
        cartaEl.classList.remove('sem-declarar');
        /* selo imediato e carta pra frente, sem redesenhar
           a mesa no meio do segurar (v71) */
        cartaEl.classList.add('declarada-frente');
        cartaEl.style.zIndex = '40';
        var seloEl = cartaEl.querySelector('.selo-vale');
        if (!seloEl) {
          seloEl = document.createElement('span');
          seloEl.className = 'selo-vale';
          cartaEl.appendChild(seloEl);
        }
        seloEl.textContent = 'vale ' + item.sel.declared;
      }
    }
    var jogarEl = document.querySelector('.botao.jogar.ao-lado');
    if (jogarEl) {
      var jogavel = podeJogar(ui.view);
      jogarEl.disabled = !jogavel;
      jogarEl.classList.toggle('piscando', jogavel);
    }
    var dicaEl = document.querySelector('.acoes-dica');
    if (dicaEl) dicaEl.outerHTML = statusHtml(ui.view);
  }
  function encerrarSegurarSetaDeclarar() {
    if (!segurarSetaDeclarar) return;
    var s = segurarSetaDeclarar;
    segurarSetaDeclarar = null;
    if (s.timer) clearTimeout(s.timer);
    ui.suppressClickUntil = Date.now() + 500;
    var tinhaFoco = document.activeElement === s.el;
    render(); /* Jogar acende se supera, aviso certo */
    focarDeclarar(s.el, tinhaFoco);
  }
  function repetirSegurarSetaDeclarar() {
    var s = segurarSetaDeclarar;
    if (!s) return;
    s.timer = null;
    if (!s.el.isConnected) {
      /* mesa redesenhou no meio do segurar (ação remota):
         religa na setinha nova da mesma carta, se ainda der */
      var nova = null;
      document.querySelectorAll('.declarar-seta').forEach(
        function (b) {
          if (b.getAttribute('data-uid') === s.uid &&
              Number(b.getAttribute('data-passo')) === s.passo &&
              !b.disabled) nova = b;
        });
      if (!nova) { encerrarSegurarSetaDeclarar(); return; }
      s.el = nova;
    }
    var resultado = passoDeclararCuringa(s.uid, s.passo);
    if (resultado === 'invalido') {
      encerrarSegurarSetaDeclarar();
      return;
    }
    if (resultado === 'limite') return; /* para no 1/16 */
    atualizarDeclararNoLugar(s.el, s.uid);
    /* acelera: 200ms e vai apertando até 50ms por passo */
    s.atraso = Math.max(50, Math.round(s.atraso * 0.85));
    s.timer = setTimeout(repetirSegurarSetaDeclarar, s.atraso);
  }
  document.addEventListener('pointerdown', function (ev) {
    if (!ev.target.closest || segurarSetaDeclarar) return;
    if (ev.isPrimary === false || ev.button > 0) return;
    var el = ev.target.closest('.declarar-seta');
    if (!el || el.disabled) return;
    var uid = el.getAttribute('data-uid');
    var passo = Number(el.getAttribute('data-passo')) < 0 ? -1 : 1;
    var resultado = passoDeclararCuringa(uid, passo);
    if (resultado === 'invalido') return;
    segurarSetaDeclarar = { id: ev.pointerId, el: el, uid: uid,
      passo: passo, timer: null, atraso: 200 };
    if (resultado === 'ok') atualizarDeclararNoLugar(el, uid);
    if (resultado !== 'limite') {
      /* primeiro repete só depois de segurar um pouco, pra
         toque rápido ser um passo só */
      segurarSetaDeclarar.timer =
        setTimeout(repetirSegurarSetaDeclarar, 400);
    }
  });
  document.addEventListener('pointermove', function (ev) {
    var s = segurarSetaDeclarar;
    if (!s || ev.pointerId !== s.id || !s.timer) return;
    var r = s.el.getBoundingClientRect();
    /* arrastou o dedo pra longe da setinha: para de repetir
       (o clique do soltar continua suprimido) */
    if (ev.clientX < r.left - 24 || ev.clientX > r.right + 24 ||
        ev.clientY < r.top - 24 || ev.clientY > r.bottom + 24) {
      clearTimeout(s.timer);
      s.timer = null;
    }
  });
  ['pointerup', 'pointercancel'].forEach(function (tipo) {
    document.addEventListener(tipo, function (ev) {
      if (segurarSetaDeclarar &&
          ev.pointerId === segurarSetaDeclarar.id) {
        encerrarSegurarSetaDeclarar();
      }
    });
  });
  document.addEventListener('lostpointercapture', function (ev) {
    if (segurarSetaDeclarar &&
        ev.pointerId === segurarSetaDeclarar.id &&
        !segurarSetaDeclarar.el.isConnected) {
      encerrarSegurarSetaDeclarar();
    }
  });
  window.addEventListener('blur', encerrarSegurarSetaDeclarar);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) encerrarSegurarSetaDeclarar();
  });

  /* declarar redesenha a mesa a cada toque: o foco
     volta pro mesmo chip/setinha, pra quem usa teclado não
     perder o lugar a cada incremento */
  function focarDeclarar(el, tinhaFoco) {
    if (!tinhaFoco) return;
    var seletor = '[data-action="' +
      el.getAttribute('data-action') + '"][data-uid="' +
      el.getAttribute('data-uid') + '"]' +
      (el.hasAttribute('data-valor')
        ? '[data-valor="' + el.getAttribute('data-valor') + '"]'
        : '[data-passo="' + el.getAttribute('data-passo') + '"]');
    var novo = document.querySelector(seletor);
    if (novo && document.activeElement !== novo) {
      novo.focus({ preventScroll: true });
    }
  }

  /* qualquer toque confirma (v69/v71): mexeu no declarar e
     tocou em qualquer outra parte da tela, aquela carta fica
     declarada na hora, sem espera nenhuma. O estado confirma
     já no toque; o redesenho espera soltar o dedo pra não
     quebrar o gesto que esse toque começou (arrastar carta
     da mão, botão tocado). Popup e carta escolhida têm o
     toque deles. */
  document.addEventListener('pointerdown', function (ev) {
    /* reaberta sem mudar não some sozinha, mas tocar fora
       confirma o valor que já estava (prévia v71) */
    if (replayTesteAtivo() ||
        (!ui.declararMexeu && !ui.declararReabertaSemMudar) ||
        !ev.target.closest) return;
    if (ev.target.closest('.declarar-popup') ||
        ev.target.closest('.escolhidas .carta.escolhida')) return;
    if (confirmarDeclaracaoAtual(null, false)) {
      ui.declararRenderPendente = true;
    }
  }, true);
  ['pointerup', 'pointercancel'].forEach(function (tipo) {
    document.addEventListener(tipo, function () {
      if (!ui.declararRenderPendente) return;
      ui.declararRenderPendente = false;
      setTimeout(function () {
        if (!ui.animando) render();
      }, 0);
    });
  });

  /* ---------- eventos (delegação por data-action) ---------- */
  document.addEventListener('click', function (ev) {
    if (Date.now() < ui.suppressClickUntil) return;
    var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');
    if (replayTesteAtivo() && action !== 'teste-replay-pular') {
      return;
    }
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
        /* da tela inicial e do "Tentar de novo": abre o popup
           com o código preservado, no mesmo véu (v81) */
        abrirPopupEntrar();
        break;
      case 'fechar-popup-entrar':
        closeModal();
        break;
      case 'teste-quantidade': {
        lerConfigTeste();
        if (ui.testeConfig) {
          ui.testeConfig.quantidade =
            Number(el.getAttribute('data-qtd')) || 2;
          renderConfigTeste();
        }
        break;
      }
      case 'teste-comecar': iniciarTeste(); break;
      case 'teste-cancelar':
        ui.testeConfig = null;
        abrirPopupEntrar(); /* volta ao código, preservado */
        break;
      case 'teste-trocar-proxima': trocarParaProximaTelaTeste(); break;
      case 'teste-replay-pular': concluirReplayTeste(true); break;
      case 'entrar-com-codigo':
        if (!codigoCompleto(ui.codigoDigitado)) {
          var campoCodigo = $modal.querySelector('.codigo-sala-input');
          if (campoCodigo) {
            campoCodigo.classList.remove('treme');
            void campoCodigo.offsetWidth;
            campoCodigo.classList.add('treme');
            campoCodigo.focus();
          }
          break;
        }
        enterByCode(ui.codigoDigitado);
        break;
      case 'ler-qr':
        /* câmera existente, sem mudar: cancelar/voltar reabre o
           popup com o código preservado (v81) */
        openScanner(function (texto) {
          acceptInvite(texto);
        }, function () { abrirPopupEntrar(); });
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
        abrirPopupEntrar(); /* código preservado (v81) */
        break;
      case 'cancelar-entrada':
        abrirPopupEntrar(); /* código preservado (v81) */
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
      case 'ver-video': abrirVideo(); break;
      case 'video-tentar-de-novo': abrirVideo(true); break;
      case 'regras-aba': {
        var mexer = el.getAttribute('data-aba') === 'mexer';
        ['regras', 'mexer'].forEach(function (nome) {
          var ativa = (nome === 'mexer') === mexer;
          var aba = document.getElementById('aba-' + nome);
          var painel = document.getElementById('painel-' + nome);
          if (aba) {
            aba.classList.toggle('ativa', ativa);
            aba.setAttribute('aria-selected', ativa ? 'true' : 'false');
          }
          if (painel) {
            painel.classList.toggle('ativo', ativa);
            if (ativa) painel.scrollTop = 0;
          }
        });
        break;
      }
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
          if (!ui.teste) {
            try {
              localStorage.setItem('pipoca-cor',
                el.getAttribute('data-cor'));
            } catch (e) { /* ok */ }
          }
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
      case 'voltar-carta-fora':
        ev.stopPropagation();
        confirmarVoltarFora(el.getAttribute('data-uid'));
        break;
      case 'fechar-evidencia':
        if (!ui.animando) fecharEvidencia(false);
        break;
      case 'declarar-valor': {
        /* Nível 3 no popup uma por uma: tocar no mesmo valor
           desclica e fica sem nenhum, pra pensar de novo;
           tocar no outro troca; confirma no toque fora ou no
           debounce curto. Reaberta sem mudar, tocar no mesmo
           valor mantém o campo aberto, sem timer (v71) */
        if (!ui.view || !minhaVez(ui.view) ||
            ativaInsuperavel(ui.view)) break;
        var itemV = cartasDeclararEscolhidas(ui.view).filter(
          function (c) {
            return c.sel.uid === el.getAttribute('data-uid') &&
              nivelCarta(c.carta) === 3;
          })[0];
        if (!itemV) break;
        var valorV = Number(el.getAttribute('data-valor'));
        if (cardValues(itemV.carta.idx).n3.indexOf(valorV) < 0) {
          break;
        }
        if (ui.declararReabertaSemMudar &&
            ui.declararAtualUid === itemV.sel.uid &&
            itemV.sel.declared === valorV) break;
        itemV.sel.declared =
          itemV.sel.declared === valorV ? null : valorV;
        marcarMexeuDeclarar(itemV.sel.uid);
        var focoV = document.activeElement === el;
        render(); /* Jogar acende se supera */
        focarDeclarar(el, focoV);
        break;
      }
      case 'declarar-curinga-passo': {
        /* toque/teclado: um passo por clique. Com o dedo, o
           passo já foi dado no pointerdown (segurar repete,
           v53) e este clique chega suprimido. */
        var passoC = Number(el.getAttribute('data-passo')) < 0
          ? -1 : 1;
        if (passoDeclararCuringa(el.getAttribute('data-uid'),
            passoC) === 'invalido') break;
        var focoC = document.activeElement === el;
        render(); /* Jogar acende se supera */
        focarDeclarar(el, focoC);
        break;
      }
      case 'jogar': jogarSelecao(); break;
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
  /* v80: reabriu a página estando numa sala (minimizou, bloqueou,
     o aparelho fechou a aba) — retoma sozinho e busca o estado
     oficial, sem tocar em Continuar; convite novo no link manda
     no destino, e sair de propósito limpa a marca */
  if (!ui.pendingInvite && deveRetomarSalva()) continuarSalva();
  verificarAtualizacao(true);
})(typeof window !== 'undefined' ? window : globalThis);
