# Pipoca — versão celulares

Jogo de cartas **Pipoca** (Arthur Lacerda) para jogar nos celulares,
cada um no seu aparelho, na mesma sala. Página estática no
GitHub Pages, sem servidor próprio: a
partida é peer-to-peer, com o estado replicado em todos os aparelhos
e mensagens cifradas (AES-GCM) por um relay MQTT público
(EMQX/HiveMQ/Mosquitto), que só repassa texto cifrado.

Ícone do web app: desenho de Alexandre (pipoca nas listras
vermelhas) — favicon/manifest via `icon.svg` (PNG 512 embutido),
apple-touch-icon 180 e PNG 192 do manifest embutidos.

## Como joga

- **Tela inicial** (v36; v56 sem bandeirinhas/toldo acima do
  logo): logo recortado flutuando, botões orgânicos estilo
  adesivo na paleta do logo — *Continuar partida salva*
  amarelo, *Criar uma sala* vermelho com a *Escalada* dentro
  do botão (a pipoca da foto/logo, sem ícone; tocar nela
  liga/desliga, tocar no resto cria) e *Entrar numa sala* creme com
  contorno vermelho, que abre um popup na frente, alinhado no
  topo da tela (fundo apagado/borrado, v81/v82) com o código
  de 3 letras, *Entrar* (só
  vale com o código completo), *Ler QR Code* e *Cancelar* —
  cancelar a câmera/a busca e *Tentar de novo* reabrem o popup
  com o código preservado. Sem nome, *Criar*/*Entrar* ficam
  cinza tocáveis com a frase “Preencha seu nome para entrar”
  visível desde a abertura; insistir tocando faz a frase
  piscar/brilhar, o campo ganha borda dourada e o foco, e
  digitar/apagar o nome descinza/cinza na hora, inclusive o
  bloco inteiro do *Criar*. As pipocas decorativas ficam nos cantos de
  cima da área do logo, nunca sobre o campo “Seu nome” (retrato,
  paisagem e iPad). Mesa e sala de espera não mudaram.
- **Modo claro** (creme pipoca) ou **escuro** (o de sempre) pelo
  botão ☀/☾ no topo; a escolha fica salva no aparelho e vale pra
  tela inteira, inclusive a faixa de cima/safe-area. Botões
  sempre na paleta do jogo (laranja/marrom/dourado), nenhum verde.
- Sala com **código de 3 letras** (só letras) ou **QR Code**; nome
  obrigatório e cor do jogador (nomes na cor — as mesmas 8 cores
  do Sea Salt & Paper desde a v55: preto, vermelho, azul único,
  amarelo, verde, roxo, laranja e rosa; até 8 pessoas nunca dois
  iguais, trocar pela cor de outra pessoa troca entre os dois, e
  sala maior repete a menos usada; cor da paleta antiga de 20
  migra pra equivalente, sem colisão).
- **Número par de jogadores** (2, 4, 6, 8... até 20). Ímpar na sala
  aguarda com o aviso “precisa ser número par pra começar”; o botão
  Começar só habilita no par.
- **1 deck por par**, embaralhado separado (decks nunca se misturam):
  8 Pipocas no Nível 1 (amarelo escuro; evolução clareando:
  N2 amarelo claro, N3 amarelo pálido, N4 branco/curinga — v66)
  + Panela sem estrela por pessoa. A mão de
  dentro fica em **leque** contido na tela, com cartas grandes e
  inteiras (sem selo de nível e sem escurecer a metade de baixo):
  tocar numa carta faz ela flutuar à frente (na sua vez, sem
  texto explicativo do movimento embaixo dela — v64); arrastar
  para cima escolhe (vai para a área da frente, até 3) e para
  baixo desiste — ou segure e já arraste para cima direto do
  leque. Puxar pra baixo pega pra reposicionar (v86): numa
  carta não selecionada pega só ela, em qualquer ponto; numa
  selecionada pega o grupo junto (deslizar selecionando e
  puxar pra baixo sem soltar também vira lote; arrastar uma
  selecionada de lado continua valendo). Arrastando, as cartas
  acompanham o dedo pra baixo e saem em parte da tela sem
  tapar a mão, com o contorno tracejado de destino de cada
  uma visível na fileira; ao soltar, a seleção é liberada e
  elas descem sem brilho na nova posição. Segurar uma não
  selecionada e arrastar de lado muda só ela de posição, com
  o contorno vazio mostrando o destino.
- Opção **Escalada** ao criar a sala (dentro do botão *Criar
  uma sala*, na pipoca da foto/logo, sem ícone; ligada, ela
  doura e a chave fica vermelha), regra da casa de
  Alexandre (diferente do manual): quem abre a disputa começa
  **sempre com uma carta só**, de qualquer valor — exceção: se a
  apresentação esvazia a Panela (últimas cartas de dentro), pode
  abrir com a formação inteira e vencer a rodada na hora; a
  resposta precisa ser mais forte e respeitar a ordem da
  quantidade — mesma quantidade ou uma carta a mais, sem
  pular de 1 para 3 — com exceção de potência: categoria
  maior com menos cartas pode (par supera sequência de
  três). Sem Escalada, a abertura pode ter qualquer formação
  válida e a resposta é qualquer formação mais forte.
- Hierarquia: **carta única < sequência de duas < sequência de três
  < par < trinca**; na mesma categoria, maior valor (sequência pelo
  maior número, **não dá a volta** — 16 é o maior).
- Na sua vez, apresente uma formação de dentro da Panela declarando os
  valores (Nível 3: um dos dois impressos; curinga do Nível 4:
  qualquer 1–16) ou passe. Declarar é **uma carta por vez**
  (v69, prévia preview-declarar-3s aprovada): popup compacto
  centralizado sobre a segunda metade das cartas do
  adversário (não tampa a primeira metade nem as suas
  cartas), a carta da vez com borda vermelha grossa e a mão
  acesa normalmente — Nível 3 escolhe um dos dois valores
  impressos (liga/desliga: tocar de novo desclica) e o
  curinga usa as setinhas **‹ valor ›** (sem valor, › começa
  em 1 e ‹ em 16; trava em 1–16; **segurando a setinha o
  número repete acelerando — soltou, parou** — v53). Sem
  espera (v71): determinou o valor, o selo **vale N** já
  aparece embaixo da carta e ela **vem pra frente** das
  vizinhas, mesmo com as outras ainda sem declarar.
  **Tocar em qualquer outra parte da tela confirma** na
  hora e avança pra próxima (tocar direto noutra escolhida
  abre a declaração dela); sem tocar, só um **debounce
  curto de 650ms** entre mexidas confirma, pra não cortar
  os toques rápidos nas setinhas. Tocar numa já declarada
  reabre o campo **sem tempo pra sumir enquanto o valor
  não mudar**; mudou, volta o debounce. Terminando a
  última, o popup some direto e o Jogar habilita na hora
  se superar. O nome da formação
  fica logo acima das cartas do centro, em fonte menor.
  Fora da vez, o popup fica visível desabilitado. Seleção manual; o botão **Jogar fica ao
  lado das cartas escolhidas** na área da frente (o botão
  **Passar fica no topo**, na linha da rodada/vez) e **só
  habilita** se a formação superar a ativa (e
  respeitar a Escalada); demorando com a formação jogável, ele
  pisca aos 10, 20 e 30 segundos e para (mudar a escolha reinicia
  o relógio; reduced-motion sem piscada).
- Formação superada: o dono recolhe pra dentro da Panela e cada
  carta sobe de nível (N1→N2, N2→N3, N3→N4, N4 continua
  curinga — v65), com animação girando/virando e a palavra
  **no topo de cada carta**: subiu sem virar curinga, escreve
  *Evoluiu*; quando vira curinga (Nível 4), ou já era curinga e
  é superada, escreve *Estourou* (duas juntas, cada uma com a
  sua). Nos dois casos volta pra dentro como curinga, pra usar
  de novo — curinga vencido não sai de vez (v63; carta presa no
  legado `saiu` de partida salva até a v62 é recuperada pra
  dentro pelo `sanitizeState`, sem duplicar).
  As cartas recolhidas da formação superada ficam com borda
  laranja escuro por 30s pra serem achadas no leque.
- **Trinca de 16 é insuperável** (manual págs. 4–6: a resposta
  precisa superar, empate não vale, valores 1–16 e trinca é a
  categoria mais forte; conferida a Escalada, é a única formação
  sem resposta — par de 16 ainda recebe trinca, 2→3). O jogo
  mostra a jogada por 3 segundos para todos, declara que o dono
  ganhou a disputa e não libera jogar por cima: o próximo só
  passa, com o botão **Passar piscando** e a escolha da carta
  **de fora** que volta para dentro da Panela abrindo sozinha
  (sem carta elegível fora, abre estourar uma de dentro ou
  confirmar o passe). Trinca de 16 esvaziando a Panela vence a
  rodada na hora, sem passe.
- **Um passe encerra a disputa**: quem passa escolhe uma carta de
  fora para voltar para dentro **no mesmo nível, sem estourar nem
  evoluir** (manual pág. 08/18; curinga de fora nunca volta;
  sem carta elegível fora, estoura uma de dentro à escolha dele —
  se for curinga, continua dentro como curinga).
  A escolha (v50, prévia preview-voltar-carta aprovada): as de
  fora abrem em leque com uma seta gordinha opaca pedindo
  *arraste pra cima* (frase com contorno leve em cada letra,
  sem bloco atrás — v52, prévia aprovada); arrastando a
  carta elegível pra cima ela fica levantada e aparece o botão *VOLTAR ESTA CARTA DA
  PANELA* (estilo JOGAR/PASSAR) — tocar nele conclui o passe;
  toque simples na carta só levanta, não conclui. Fora da vez,
  sem seta nem botão. O botão *Nova rodada* ficou legível no
  modo claro (âmbar com letras marrons; escuro como estava). O
  dono da formação põe aquelas cartas fora, sem mudar de nível. Nova
  abertura: com 4+, o próximo depois de quem passou (pulando o dono,
  se for ele); a 2, o dono abre. Quem deve abrir/responder sem carta
  dentro só pode passar (volta uma de fora; se só tiver curinga fora
  ou nada, passa sem voltar nada — não trava).
- **Vitória da rodada imediata** ao apresentar uma formação e ficar
  sem Pipoca dentro: 1ª vitória põe a estrela ★ na Panela, 2ª vence
  a partida. Nova rodada redistribui no Nível 1 mantendo as estrelas.
  Na 2ª vitória, todos veem a animação de vencedor em tela cheia:
  a panela de pressão treme, sai pipoca e uma estrela que fica no
  topo, sai mais pipoca e a outra estrela, explosão final de
  pipocas/confetes e só “NOME venceu a partida!”, com o nome na
  cor que o jogador escolheu (v62; sem legendas; três pipocas
  grudadas desenhadas na panela, uma à frente).
  Tocar só fecha depois que o nome apareceu, voltando à mesa com
  *Nova partida*; movimento reduzido vai direto ao resultado;
  reconectar com a partida já encerrada não repete a animação.
- 1ª rodada: quem começa é **sorteado** e informado a todos; nas
  seguintes, quem abre gira para o próximo na ordem.
- **Ninguém vê quantas cartas o outro tem** (nem dentro, nem fora) —
  só nome/cor/estrela/vez e a formação ativa pública.
- Topo com o logo Pipoca no lugar de "Pipoca celulares" (v40),
  *Rodada N* num dentinho reduzido logo abaixo do
  cabeçalho (v51, prévia aprovada), *Convite* e, só depois que alguém ganha
  uma rodada, *Placar* (v54, prévia aprovada: estrelas grandes
  ☆☆/★☆, *x de 2*, quantas rodadas cada um venceu, quanto
  falta pra vencer a partida, líder destacado e histórico
  rodada a rodada com os dados reais); abaixo, na sua vez *Sua vez* em vermelho
  luminoso piscando (v58; esperando o outro, *Vez de NOME*
  alinhado à esquerda, nome longo cedendo espaço com
  reticências pra não cortar o botão) — e o botão desenhado *PASSAR A VEZ* menor
  no canto direito, inteiro (v45/v47, prévia aprovada; o
  *JOGAR* desenhado ao lado das escolhidas é justo em volta
  da palavra e um pouco maior, 88px; segurar esses
  botões-imagem não abre o menu do iOS de
  compartilhar/salvar/copiar, v48) — sem as linhas
  "NOME jogou..."/"NOME jogando..." (removidas na v40). Quando o adversário
  passa, a formação vencedora voa do centro pra trás/fora da
  Panela do dono (v59, prévia aprovada; clones no `body`,
  redesenho não apaga nem reinicia; movimento reduzido sem voo). Na vez
  de outra pessoa o *PASSAR A VEZ* fica visível desabilitado
  (v39: nada some da mesa); na sua vez, *Sua vez* vermelho
  pisca à esquerda; quando a vez chega, toca o sonzinho de dois
  toques do Sea Salt & Paper (com vibração curta onde há) e a
  borda da tela pisca duas vezes dentro da área segura, sem
  cobrir o conteúdo (v42 — não é a borda permanente que saiu
  na v20 por não acertar o tamanho da tela). No fim da rodada,
  quem ganhou ouve uma fanfarra subindo e quem perdeu três
  notas descendo, com vibração onde o aparelho permite (v60;
  uma vez por rodada, reconexão não repete). Declarando um
  valor na sua vez, o popup compacto fica sobre a segunda
  metade das cartas do adversário e a mão fica acesa
  normalmente, pra seguir escolhendo as outras cartas em
  qualquer ordem (v67/v69: começar pela carta de declarar,
  ex. Nível 3 declarando 15 contra par de 16, não trava os
  outros dois 15 da trinca; o aviso de que não supera só sai
  com a seleção completa); esperando o outro, popup
  desabilitado. Todas as telas têm a
  altura medida do `visualViewport` (`--altura-visivel`, com
  `100dvh` de reserva), cabem na área do aparelho (celular,
  iPad ou tablet) e não rolam nem quicam ao arrastar pra
  cima/baixo (v70; v41 já tinha tirado o `min-height:100lvh`
  da mesa, que empurrava a Panela pra baixo da dobra). Na
  inicial o logo cede altura e, com o teclado aberto, ela
  compacta; na sala, a lista de quem já entrou rola por
  dentro. Só rolam internamente o Como jogar, as janelas e
  essa lista, com overscroll contido — o gesto fora deles é
  bloqueado no `touchmove`/`wheel`.
  No celular o jogo é só em pé (retrato): onde o navegador
  deixa, a página trava a orientação em retrato
  (`screen.orientation.lock`, ex. Android instalado/tela
  cheia); no Safari do iPhone, que não oferece essa trava
  numa página, deitar o celular mostra um aviso em tela
  cheia pedindo pra virar de volta e bloqueando o jogo até
  voltar pro retrato, com o layout contido na coluna de
  retrato atrás dele (v44). No iPad/tablet, deitado pode —
  a classificação é pelo menor lado físico da tela (celular
  abaixo de 600px CSS; iPad mini tem 744) e o manifesto usa
  `orientation: any` pra não travar o tablet. Voltar pro
  retrato restaura a mesma disposição: a rotação agenda
  reconferências depois que o Safari assenta as medidas
  (quadro + 60/180/400/800ms), zera o scroll retido e
  redesenha o leque só se a medida mudou (v43 — antes o
  `orientationchange` gravava medidas de transição e nada
  redesenhava depois).
  Disposição e tamanhos da preview-panela-maior aprovada
  (centro/escolhidas/mão/Panela +5% inteira na tela, v40/v41;
v45 subiu a Panela pra sombra aparecer inteira no claro),
  sem rótulo "NOME jogou"/"Você jogou" sobre a formação ativa
  (v41). A carta da **Panela** fica no meio, com as cartas de
  fora em leque fechado atrás dela; tocar nela abre as de fora em
  leque à frente, com o fundo apagado, para escolher a que volta ao
  passar (ela entra com borda laranja escuro por 30 segundos).
  Sem frase de status redundante no meio da mesa ("Supere...",
  "Escolha até 3", "pode jogar" saíram na v6): só aparece o aviso
  que explica por que não dá pra jogar (formação inválida, não
  supera/Escalada, sem Pipoca dentro). O aviso "Declare o valor da
  carta escolhida" saiu dessa linha (ficava por baixo das cartas):
  virou pílula flutuante visível que aparece e some a cada 10
  segundos enquanto houver carta escolhida sem valor declarado
  (v10; reduced-motion fica visível parada). Carta
  segurada/arrastada/flutuante sempre inteira, com a borda branca
  completa (tamanho real do layout, sem o corte do retângulo da
  carta girada no leque; saiu na v7).

O *Como jogar* dentro do jogo tem duas abas desde a v56 —
*Regras do jogo* e *Como mexer na tela* (passos com desenho
grande da mesa de verdade, no espírito do Sea Salt) — e
acompanha estas regras.

O **vídeo de como jogar** (v68, aprovado por Alexandre;
720×1280, 2min43s, 11 capítulos) fica dentro do jogo igual ao
Sea Salt: ícone *Ver o vídeo* embaixo na tela inicial (ao lado
do *Como jogar*), na sala de espera e no menu da mesa. Tela
cheia, sem lista de capítulos — setas nas laterais trocam de
capítulo (nome aparece por um instante), dois toques numa
metade voltam/avançam 10s com aviso −10s/+10s, toque no centro
pausa/toca, progresso/tempo embaixo e ✕ discreto. O vídeo vai
embutido em base64 em `video-parte-1.js` … `video-parte-14.js`
(~1,2MB cada), baixado em sequência sob demanda só ao tocar em
*Ver o vídeo* (“Preparando o vídeo… X%”), depois toca de blob;
abrir/fechar não perde estado da partida.

## Arquitetura

Mesma arquitetura provada no Sea Salt & Paper (projeto separado; o
Sea Salt não foi tocado):

- `index.html` + `styles.css` + `app.js` — página estática, modos
  claro/escuro, tema pipoca amarelo/laranja/vermelho do logo.
  `app.js` tem (1) motor puro,
  (2) convite/tópicos/criptografia + núcleo peer-to-peer e (3)
  interface; as partes 1–2 rodam em Node para os testes
  (`module.exports` com guarda, sem DOM no `require`).
- `cards-data.js` — faces das cartas (WebP em data URL):
  `PIPOCA_CARTAS = { deck: [{n1, n2, n3: [a, b], frente, verso} × 16],
  panelaSem, panelaCom }`. Carta em pé e inteira, sem escurecer a
  metade de baixo e sem selo de nível: N1 frente 180° (amarelo
  escuro), N2 frente 0° (amarelo claro), N3 verso 0° (amarelo
  pálido) e N4 verso 180° (branco). Sem esse arquivo o jogo continua
  jogável com blocos de valores.
- `vendor/` — `mqtt.js`, `qrcode.js` (gerar QR) e `jsqr.js` (ler QR
  pela câmera), copiados do projeto do Sea Salt.
- Sala: segredo de 128 bits só no convite (QR) ou no convite retido
  cifrado pela chave do código de 3 letras (PBKDF2); tópicos MQTT
  derivados de hash do segredo; código publicado retido, republicado
  por quem estiver presente; ↻ gera código novo sem desconectar
  ninguém; colisão de código resolve escolhendo pelos nomes.
- Ações com número de sequência + snapshot para entrar/reconectar;
  empate de sequência resolve pelo menor id de ator (inclusive
  snapshot com o mesmo seq e estado diferente); presença por
  heartbeat (5s, desconectado após 15s, presença carrega o seq);
  persistência local (estado + seleção) e *Continuar partida
  salva*; auto-atualização fora de partida (na tela inicial/sala
  recarrega, no meio da partida só avisa).
- **Reconexão ao retornar** (v80, regra permanente): minimizar,
  bloquear a tela, trocar de aba, perder a conexão ou reabrir a
  página — ao voltar (`visibilitychange`/`pageshow`/`focus`/
  `online`), o jogo cutuca o MQTT (reconexão automática de 3s,
  socket meio-aberto forçado uma vez se nada chegar), anuncia
  presença, pergunta quem está aí e pede o snapshot oficial
  (maior seq dos pares), repetindo em rajada curta (2/5/10/20s)
  enquanto instável, além do heartbeat. A tela restaura na hora
  com o estado local e de novo com o snapshot; cronômetros por
  relógio (piscadas, apresentação da insuperável, declarar)
  recalculam pela hora. Reabrir a página estando numa sala
  retoma sozinho da partida salva (sair de propósito limpa a
  marca; convite novo no link manda no destino). Duplicados são
  ignorados por seq do envelope e seq+ator da ação; quem está na
  frente propaga o estado dele pelo mesmo pedido de snapshot.
- RNG semeado no estado replicado (xoshiro128**): distribuição e
  sorteio iguais em todos os aparelhos, sem anfitrião-autoridade —
  quem cria a sala é só o primeiro jogador e sair não derruba os
  outros. Nomes sempre escapados na tela.

## Testes

```sh
node --check app.js
node tests/test.js
```

`tests/test.js` cobre hierarquia, escalada, sequência sem volta,
declarar N3/N4, estouro inclusive N4 voltando pra dentro, passar
voltando/escolhendo/sem elegível estourando, fim de disputa e
abridor (2 e 4+), formação insuperável (trinca de 16,
com/sem escalada e passe de quem perdeu), vitória/estrela/2ª vitória, par/ímpar pra começar
(até 20), distribuição por decks sem misturar, sorteio e rotação do
starter, privacidade da visão, peer-to-peer (sequência/snapshot/
presença, recuperação de ação perdida no relay) e
convite/código/criptografia e sala de teste secreta XXX
(v83: código reservado/nunca sorteado, configuração 2/4/6,
cores distintas, fluxo jogando/passando alternando a tela
com peer local sem envios, isolamento e Como jogar sem
revelar; v85: replay ao trocar de tela — fila por jogador,
efeitos/durações por perspectiva, poda do histórico e
privacidade do detalhe do passe).

- **Reposicionar natural** (versão 87): soltar grava a vaga
  escolhida — grupo da mão (puxar pra baixo/de lado), grupo
  erguido e deslocado de lado, carta única erguida e carta
  ampliada/em evidência arrastada de lado descem na nova
  posição, sem voltar pra origem. Cartas da frente arrastadas
  pra baixo voltam **juntas, na ordem da frente, pra vaga do
  dedo** (toque continua devolvendo só a tocada; declarar
  reabre no toque e arrasta o grupo no arrasto). A mão abre
  espaço animada com tracejado por carta, a área da formação
  só acende com o arraste sobre ela e o grupo desce voando
  pra vaga. Sem frase nova; claro/escuro coerentes. NÃO
  publicada ainda (sem push).
- **Selecionar só tocando** (versão 88, prévia aprovada):
  deslizar sobre a mão não seleciona nada; toque seleciona
  na mão com brilho, uma de cada vez até 3, tocar de novo
  desmarca. Reposicionar uma/lote e arrastar pra cima
  preservados; círculo demarcando onde soltar pra jogar
  removido. Sem push.
- **Tocar e arrastar de lado** (versão 89): tocar numa carta
  e já arrastar de lado, sem soltar nem segurar parada,
  reposiciona na hora — só ela se não estava selecionada, o
  grupo junto se estava. Sem push.
- **Arrastar rápido pra cima** (versão 90, prévia aprovada):
  pegar uma carta e já subir rápido, mesmo diagonal e curto,
  leva pra frente/JOGAR — gesto sem destino continua sendo
  avaliado, reposicionando subir converte com limiar menor e
  a posição/velocidade do soltar contam (flick). Sem push.
- **Área tracejada acende** (versão 91, prévia aprovada):
  arrastando pra cima, ao encostar na área tracejada ela e a
  flecha acendem num tom mais claro, com brilho sutil;
  afastando ou soltando, apagam. Só o brilho, sem frase nova.
  Sem push.
- **Sobrepor a mesa + retirar só uma + entrada do
  adversário** (versão 92, prévias aprovadas): já tendo carta
  na mesa, não há tracejado nem flecha — as escolhidas ficam
  sobrepostas à formação da mesa em leque de 11 graus, cartas
  juntas com o número da direita coberto, cobrindo um pouco
  mais da metade de baixo da mesa sem cobrir o nome (o
  tracejado que acende fica só na abertura). Segurar uma
  escolhida e arrastar pra baixo retira **só ela**, pra vaga
  do dedo — as outras ficam na frente (substitui o retorno
  do grupo da v87; toque e declarar intactos). Quando o
  adversário joga, a formação dele entra pela esquerda,
  pousa sobre a que estava na mesa por um tempo mínimo e só
  então as superadas evoluem/estouram; depois a nova sobe
  pra vaga do centro. Replay da sala teste reproduz a
  entrada. Como mexer atualizado. Sem push.
- **Vencidas saem por trás** (versão 93, prévia aprovada):
  quem vence a disputa cobre as cartas superadas inclinado
  pra esquerda, em leque de 11 graus; depois de um tempo
  mínimo elas clareiam e saem por trás das vencedoras, pelo
  meio da mesa em direção à borda — como saindo do celular —
  uma atrás da outra e no mesmo tamanho das cartas da mesa,
  sem encolher. Só depois o dono vê o Evoluiu/Estourou e a
  formação vencedora sobe pro centro. Vale vencendo você ou
  o adversário; replay da sala teste reproduz. Como mexer
  atualizado. Sem push.
- **Sala teste: toque cicla de usuário** (versão 94): na
  sala `XXX`, tocar na bolinha/seletor de cores no topo já
  muda direto para o próximo usuário, em ciclo na ordem da
  configuração — com 2 alterna, com 4/6 avança um por toque
  e volta ao início — sem abrir o popup de escolha da v83
  (removido, com o CSS dele; sem frase nova na tela). A
  troca dispara o mesmo caminho de antes: seleção de cada
  um guardada/restaurada e replay do que aquela tela não
  viu (faixa/Pular, interação travada até a fila acabar,
  aviso de vez só depois); durante o replay o toque não
  troca. Isolamento local, título "Sala teste" e `XXX`
  nunca gerado como código real preservados. Como mexer
  sem mudança (não menciona a sala de teste). Sem push.

## Limites conhecidos (v21)

- Sem teste em aparelhos reais da v21: leque/gestos/Panela no celular,
  câmera do QR e brokers públicos precisam de conferência ao vivo.
- Como no Sea Salt, o estado completo replica em todos os aparelhos
  (a tela esconde a mão alheia; um jogador determinado com acesso ao
  código da página conseguiria inspecionar o estado).
- Caso raro sem regra no manual: se todos ficarem sem carta dentro e
  só com curinga fora, ninguém consegue abrir — o jogo não trava a
  tela (sempre dá para passar), mas a rodada não anda. Ver
  `BACKLOG.md`.

- **iPad/tablet proporcional** (versão 72, igual ao Nanatoridori): uma escala só — celular escala 1 (nada muda no iPhone); iPad em pé ~1,64× e deitado ~1,14× em mão, centro, escolhidas, Panela, botões, cabeçalho, janelas e tela inicial, limitado pela altura pra mesa caber deitada.

- **Cartas da mão maiores** (versão 73): tamanho máximo da prévia aprovada, +6% (108×151 px num celular de 393 px), passo do leque mantido para não esconder mais os números.

- **Panela maior** (versão 74): tamanho máximo da zona, +11% (91,6×128 px num celular de 393 px), com as cartas de fora atrás no mesmo tamanho para não esconder mais; telas baixas também no limite da zona, sem corte.
- **Teclado no Android** (versão 75): abrir o teclado para digitar nome/código não mostra mais “Vire o celular de volta” — o aviso de paisagem usa a orientação real do aparelho, não a altura visível encolhida pelo teclado.
- **Leque sem corte** (versão 76): com a mão cheia, as cartas das extremidades ficam menos inclinadas (pontas a 7° em vez de 11° no celular) para o canto não cortar na borda da mesa — sem reduzir o tamanho máximo das cartas.
- **Leque mais reto e cartas maiores** (versão 77): prévia `preview-mao-angulo` aprovada na opção pontas a 3° — cartas da mão +11% (120×167 px num celular de 393 px), mesmo passo de 30,7 px para não esconder mais os números, arco achatado para a altura total não invadir a área das escolhidas e cantos dentro da mesa.
- **Deslizar selecionando** (versão 78): deslizar o dedo sobre a mão seleciona as cartas por onde ele passa, até 3, também esperando a vez; a selecionada continua na mão, sobe um pouco e ganha leve brilho dourado nas bordas (claro/escuro, prévia aprovada). Arrastar pra cima leva as selecionadas juntas — soltando em cima na sua vez com formação que supera, joga; soltando antes ou esperando, voltam mantendo a seleção. Toque numa selecionada desmarca. Sem frase nem tracejado novo na mesa; reordenar continua segurando a carta e arrastando de lado.
- **Escolhida sai da mão** (versão 79): arrastar as selecionadas pra cima e soltar em cima na sua vez faz delas a opção na frente — elas somem da mão e o leque fecha, sem parecer que existe outra carta igual embaixo (prévia aprovada). JOGAR e declarar valem só para as da frente; tocar numa escolhida devolve pra mão. Esperando, a seleção fica na mão com brilho. Sem frase nem tracejado novo.
- **Reposicionar o grupo selecionado + reconexão ao retornar** (versão 80): prévia `preview-reposicionar-solta` aprovada — arrastar de lado uma carta selecionada move o grupo selecionado junto (2–3 cartas, continua junto; uma só também, sem segurar ~0,28s), as outras abrem espaço e, ao soltar, a seleção do grupo é liberada e as cartas descem sem brilho na nova posição, jogando ou esperando, claro ou escuro, sem frase nem tracejado novo. Deslizar sobre não selecionadas continua selecionando (brilho dourado) e arrastar pra cima continua levando as selecionadas juntas pra frente, sumindo da mão sem duplicar; segurar uma não selecionada e arrastar de lado continua reordenando só ela com o contorno vazio, e escolhida da frente não é apagada ao reposicionar o grupo da mão. Junto, a regra permanente de reconexão ao retornar (acima, em Arquitetura). Como mexer atualizado. NÃO publicada ainda (sem push).
- **Popup do Entrar + piscar do nome** (versão 81): prévia `preview-entrar-popup-interativo` aprovada — *Entrar numa sala* abre popup na frente com fundo apagado/borrado (não expande mais na tela inicial), código de 3 letras, *Entrar* só com o código completo (incompleto cinza tocável treme o campo), *Ler QR Code* (câmera existente) e *Cancelar*; cancelar câmera/busca e *Tentar de novo* reabrem o popup com o código preservado, sem empilhar véus (mesmo véu único do modal), popup centrado na área visível pro teclado não cobrir, claro/escuro coerentes. Corrige o piscar quebrado: `avisarFaltaNome` usava `ok` indefinido e quebrava antes de piscar/focar, e digitar o nome não descinzava o bloco composto do *Criar* até redesenhar — agora frase visível desde a abertura, insistir pisca/brilha com borda dourada e foco, digitar/apagar habilita/cinza na hora. Como mexer atualizado. NÃO publicada ainda (sem push).
- **Popup do Entrar no topo** (versão 82): a janelinha *Entrar numa sala* deixa de ser centrada e fica alinhada no topo da área visível, com respiro + safe-area, teto de altura na área visível e rolagem interna se ela ficar curta — o teclado abrir/fechar não faz o popup pular nem cobre código/botões. Só o alinhamento mudou: código de 3 letras, *Entrar* só completo (incompleto treme), *Ler QR Code*, *Cancelar*, nome obrigatório com piscar corrigido, código preservado ao voltar da câmera/busca, véu único sem empilhar e claro/escuro intactos; os outros modais continuam centrados. Como mexer sem mudança (o passo já dizia só "abre uma janelinha"). NÃO publicada ainda (sem push).
- **Sala de teste secreta XXX** (versão 83): digitar `XXX` em
  *Entrar numa sala* abre a configuração de teste — quantidade
  par (2, 4 ou 6) e nomes editáveis (o primeiro vem do nome da
  inicial, cores distintas como na entrada real) — e *Começar*
  abre a mesa local com o motor/regras de verdade, respeitando
  a Escalada como está configurada na inicial. Na mesa, um
  botãozinho no topo repartido nas cores dos jogadores abre o
  popup de trocar de tela (nome na cor, marca “vez” em quem
  está na vez, ✓ na tela atual); trocar muda nome/mão/Panela/
  indicação de vez pra perspectiva daquela pessoa, e a seleção
  de cada um fica guardada em memória ao alternar. Isolado:
  peer local sem rede (`local: true`, nenhum MQTT), sem salvar
  partida, sem encostar na partida salva/configurações reais
  (sair preserva a marca de retomar e o convite pendente) e
  sem botão visível novo na inicial/mesa real — `XXX` nunca é
  sorteado nem aceito como código de sala de verdade (sala
  salva antiga com esse código ganha um código novo ao
  retomar). Não aparece no Como jogar. Claro/escuro coerentes.
  NÃO publicada ainda (sem push).
- **Caret do código + título da sala de teste** (versão 84): no iOS o caret azul aparecia fora do campo do código no popup "Entrar numa sala" — com o código focado, o véu perde o backdrop-filter (fundo escurece um pouco para compensar). Títulos de teste: "Sala teste". Só interface.
- **Replay ao trocar de tela na sala de teste** (versão 85): na
  sala `XXX`, trocar de tela/perspectiva reproduz antes da
  vez/interação as ações públicas que aconteceram enquanto
  aquela tela não estava sendo vista, na ordem e na
  perspectiva de quem entra — sorteio/nova rodada, formação
  jogada no centro com aviso de quem jogou/superou,
  Evoluiu/Estourou pra quem foi superado, passe com o voo da
  formação pra fora pro dono, apresentação de 3s da trinca de
  16, fim de rodada com som e a animação do vencedor (espera
  o toque que fecha). Faixa “Revendo N de M” com *Pular*;
  durante a fila a mesa/cabeçalho ficam inertes e “Sua vez”,
  som/borda da vez, Jogar/Passar e seleção só aparecem no
  fim. Histórico só em memória no teste (foto do estado por
  ação pública, podada quando todas as telas viram);
  reordenar a mão/trocar de cor não reproduzem (sem animação
  pros outros) e o detalhe privado do passe continua só de
  quem passou. Jogo real, rede e partida salva intactos;
  claro/escuro coerentes e movimento reduzido encurta os
  passos. NÃO publicada ainda (sem push).
- **Sobreposição das fotos físicas** (versão 95, prévia
  preview-sobreposicao-fotos-v2 aprovada): atrás, em cima e
  deslocada pra direita, a formação que já estava na mesa,
  quase reta (0°; −2/+1°; −4/−1/+3°), números de cima
  aparecendo; na frente e por cima, deslocada pra baixo e
  pra esquerda, a recém-colocada no **mesmo tamanho** das
  cartas da mesa, borda de cima cruzando as de trás logo
  abaixo dos números de cima (35% da altura), em leque de
  11 graus — uma só já inclinada a −11°, duas a −11/0°,
  três a −11/0/+11°, topos subindo pra direita, cada
  seguinte por cima cobrindo o número da direita da
  anterior. Vale pras escolhidas sobre a mesa e pra
  animação de quem vence (entrada do adversário pela
  esquerda, tempo mínimo, superadas saindo por trás no
  mesmo tamanho e subida ao centro preservados). Retirar
  só uma, declarar e JOGAR ao lado intactos. Como mexer
  atualizado. Sem push.
- **Animações no meio, fluidas** (versão 96, vídeo dele):
  cartas apareciam embaixo da tela e a tela se dividia —
  `.carta { position: relative }` vinha depois dos clones
  fixos com a mesma especificidade e eles caíam no fluxo da
  página. Clones agora fixos de verdade (especificidade
  maior + inline), poses relativas ao centro já desenhado
  sem reaplicar o dy (sem salto), atrás deslizando pra
  direita, vencedora deslizando da frente (ou entrando pela
  esquerda no replay) até a cobertura e subindo pra vaga
  real — tudo no meio da tela, entre a mesa e a mão. Como
  mexer atualizado. Sem push.
- **Arrastando na frente de todas** (versão 97, vídeo dele):
  subindo uma carta — ou duas juntas — pra juntar às que já
  estão na frente, enquanto segura elas ficam na frente de
  todas lá em cima; ao soltar, se posicionam junto das
  demais como sempre, antes do JOGAR. Como mexer atualizado.
  Sem push.
- **Retângulo só de quem abre** (versão 98): na abertura,
  sem carta na mesa, a área tracejada aparece só pra quem
  abre a disputa — quem espera a carta do adversário não vê
  retângulo nenhum (na partida normal já era assim; o vazamento
  era no replay da sala teste). Como mexer atualizado.
  Sem push.
- **Carta surge, não já está lá** (versão 99, vídeo dele):
  no jogo e no replay da sala teste, a formação do
  adversário não aparece na mesa antes da animação — ela
  surge deslizando pela esquerda até pousar, sem duplicar
  e sem piscar na vaga final. Causa no replay: o primeiro
  passo capturava a tela final de quem jogou (a carta já
  estava lá e ainda entrava outra igual); agora cada ação
  guarda a foto de antes e o passo desenha ela (sem
  pintar) como base da animação — abertura sem carta
  nenhuma, superando com as que estavam na mesa. No jogo
  real, os clones nascem invisíveis e só acendem já na
  pose inicial, e o nome da formação espera o pouso em
  vez de anunciar a jogada antes da carta. Como mexer
  atualizado. Sem push.
- **Vencida desce ao meio e evolui** (versão 100, prévia
  preview-vencida-desce-meio-evolui aprovada; vídeo dele:
  a carta vencida saía pela direita): em vez de sair pela
  direita, a formação superada desce por trás da vencedora
  até o meio da tela — uma atrás da outra, no mesmo
  tamanho, formações de 2/3 abertas no passo da mesa — e
  evolui ali, clareando com leve impulso/brilho, assenta e
  some enquanto a vencedora sobe pro centro. Só depois da
  evolução no meio o dono vê o Evoluiu/Estourou de sempre.
  Vale vencendo você ou o adversário; replay da sala teste
  reproduz (passos alongados). Entrada pela esquerda,
  cobertura em leque de 11 graus, tempo mínimo sobreposta,
  abertura, vitória da rodada, movimento reduzido e arrasto
  em andamento intactos. Como mexer atualizado. Sem push.
- **Desce, evolui, desce pra mão** (versão 101, prévia
  preview-vencida-evolui-desce-mao aprovada; vídeo dele: a
  vencida sumia no meio e a evoluída já estava na mão): a
  superada desce ao meio, para ali e evolui clareando sem
  desaparecer — na tela do dono vira o nível novo no auge
  do impulso — e só então a mesma carta desce de novo: pra
  mão do dono, que abre espaço deslizando e recebe ela na
  vaga (a real fica escondida até o pouso, sem duplicar e
  sem Evoluiu/Estourou por cima), ou saindo por baixo, em
  direção ao adversário, na tela de quem espera/venceu.
  Vencedora sobe pro centro enquanto ela desce. Replay da
  sala teste reproduz (passos alongados). Como mexer
  atualizado. Sem push.
- **Cartas iniciais desdobrando** (versão 102, mesma prévia
  aprovada no Nanatoridori, SEM o som de cartas batendo —
  ele não gostou; só o efeito visual): no começo da partida
  e de cada nova rodada, as 8 cartas saem do centro, uma a
  uma, desdobrando em leque até pousar na mão (~1,8s).
  Redesenho no meio continua de onde estava;
  reconexão/restauração/snapshot não repetem (só ação ao
  vivo sorteio/novaRodada e replay da sala teste, que espera
  1900ms). Enquanto desdobra, a mão não aceita gesto,
  Jogar/Passar/reordenar travados e a vez (frase, borda e
  som da vez) só aparece quando pousa; movimento reduzido
  sem animação. Como jogar atualizado. Sem push.
- **Sem check nas escolhidas** (versão 103): removido o
  símbolo ✓ amarelo no canto superior direito das cartas
  colocadas lá em cima — já está claro que elas estão lá;
  fica só o brilho dourado da escolhida. Sem push.
- **Evolui/estoura girando no meio** (versão 104, prévia
  preview-evolui-girando aprovada): a superada desce até o
  meio, para ali e gira/vira a face como antes (N2 vira,
  outros giram 360°), cada carta com seu Evoluiu/Estourou
  no topo, nível novo no meio do giro; depois desce pra mão
  do dono ou sai por baixo. Vale jogando e esperando, claro
  e escuro; frase do curinga só pro dono. Sem push.
- **Encaixe fluido atrás da Panela** (versão 105, prévia
  preview-fora-encaixe-fluido aprovada): a formação
  vencedora desce num movimento só já mirando a vaga exata
  do leque fechado atrás da Panela (tamanho, passo e giro
  finais junto com a descida), sem o ajuste/salto no fim;
  as que já estavam fora abrem espaço deslizando. Sem push.
- **Sem frase do curinga** (versão 106): removidas as
  frases explicativas “Virou curinga…”/“Já era curinga…”
  da animação — o rótulo Evoluiu/Estourou basta; a regra
  segue só no Como jogar. Sem push.
- **Atrás da Panela desde o encostar** (versão 107, prévia
  preview-fora-atras-panela aprovada): descida reta, sem
  levantadinha, com as cartas atrás da carta da Panela o
  voo inteiro — a Panela cobre conforme descem. Sem push.
- **Declarar: 1s depois de parar** (versão 108): o tempo
  pra confirmar a potência depois de parar de mexer nas
  setinhas subiu de 0,65s pra 1s. Sem push.
- **Vale N sempre visível** (versão 109, prévia
  preview-selo-lateral aprovada): carta tampada pela
  vizinha mostra o selo na lateral que aparece — esquerda,
  ou direita quando quem tampa é a atual da frente. Vale
  pras escolhidas e pra formação da mesa. Sem push.
- **Vale N no canto do rodapé** (versão 110): o selo
  girado da v109 cortava na borda; agora as pontas mostram
  o vale N menor, na horizontal, alinhado ao canto que
  aparece — inclusive a da direita com 2 cartas. Sem push.
- **Vale N só parada** (versão 111): o selo some quando a
  carta entra em animação ou arrasto; volta quando para.
  Sem push.
- **Arrasto não desce pra baixo da Panela** (versão 112):
  segurar e arrastar pra cima não joga mais a carta lá pra
  baixo; puxar pra baixo só levanta um pouco. Sem push.
- **Arrasto no lugar certo** (versão 113): a perspectiva
  do desdobramento inicial deslocava a carta arrastada pra
  baixo da Panela; agora ela só existe durante o efeito.
  Sem push.
- **Mesa sem vale N** (versão 114): a legenda da formação
  já diz os valores; selo só nas cartas escolhidas da
  frente. Sem push.
- **Superada do oponente sai pela direita** (versão 115,
  prévia aprovada): depois de parar e girar no meio, vai
  embora pela direita em vez de descer. Sem push.
- **Painel do vencedor entre as cartas** (versão 116):
  na frente das cartas de baixo, atrás das de cima, como
  na foto dele. Sem push.
- **Como mexer revisado** (versão 117): textos curtos,
  sem repetir nem narrar animação; desenhos novos de
  declarar e da superada. Sem push.
- **Regras revisadas** (versão 118): sem repetir o Como
  mexer, sem narrar animação, quem abre após passar.
  Sem push.

## v121
Continuidade visual das bordas (mesma análise do Nanatoridori
v99): a meta theme-color e o fundo do html acompanham a cor
composta visível no topo — cabeçalho do tema claro/escuro
mais o escurecimento de modal, cartas de fora, estouro ou
aviso de retrato — e restauram ao fechar. Status bar do app
instalado iOS translúcida, conteúdo nas safe areas. Regras,
animações e sincronização intactos. Assets ?v=121.

## v122
Mesmo cuidado da correção do Nanatoridori v100: sem
black-translucent (não existia antes); continuidade das
bordas só pelo theme-color sincronizado, tela fixa como
antes. Assets ?v=122.
