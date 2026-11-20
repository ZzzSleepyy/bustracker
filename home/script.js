/* ==========================================================================
   BUSTRACKER — TRANSIT FLEET OPERATING SYSTEM
   Interactive Script & Dynamic Animated Transit Route Canvas (script.js)
   Brand Palette: Expressway Cobalt (#EEF2F6 · #0F1F38 · #2355B2 · #C78E18)
   ========================================================================== */

// 1. Live Time Clock in Navigation
(function setupNavClock() {
    const el = document.getElementById('navClock');
    if (!el) return;
    const pad = (n) => String(n).padStart(2, '0');
    const tick = () => {
        const d = new Date();
        el.textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };
    tick();
    setInterval(tick, 10000);
})();

// 2. Top Scroll Progress Indicator
(function setupScrollLine() {
    const line = document.getElementById('scrollProgressLine');
    if (!line) return;

    window.addEventListener('scroll', () => {
        const scrollY = window.scrollY;
        const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
        const pct = maxScroll > 0 ? (scrollY / maxScroll) * 100 : 0;
        line.style.width = Math.min(100, Math.max(0, pct)) + '%';
    }, { passive: true });
})();

// 3. 3D Bus Scroll-Driven Canvas Engine (bus_side_to_top_30_frames)
// Smooth scroll-interpolated rotation (Side Profile -> Top View) & slow zoom-out across Stops 1 to 3
(function setupBusCanvas() {
    const canvas = document.getElementById('transitMeshCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = window.devicePixelRatio || 1;
    let scrollY = 0;
    let targetScrollY = 0;
    let mouse = { x: -1000, y: -1000, targetX: -1000, targetY: -1000 };

    function resize() {
        width = window.innerWidth;
        height = window.innerHeight;
        dpr = window.devicePixelRatio || 1;
        canvas.width = width * dpr;
        canvas.height = height * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    resize();
    window.addEventListener('resize', resize);

    window.addEventListener('scroll', () => {
        targetScrollY = window.scrollY;
    }, { passive: true });

    window.addEventListener('mousemove', (e) => {
        mouse.targetX = e.clientX;
        mouse.targetY = e.clientY;
    });

    // ----------------------------------------------------------------------
    // 3D Bus Frame Preloader (bus_side_to_top_30_frames: frame_01 to frame_30)
    // ----------------------------------------------------------------------
    const TOTAL_BUS_FRAMES = 30;
    const busFrames = [];
    let busFramesLoaded = 0;
    let currentBusFrameFloat = 0;
    let currentBusZoom = 1.0;
    let currentBusAlpha = 1.0;

    let solutionsTop = 750;
    let heroStageDocCenterY = 500;
    let heroStageHeight = 240;
    const solutionsTrackEl = document.getElementById('solutions');
    const scrollyCardsViewportEl = document.querySelector('.scrolly-cards-viewport');
    const heroBusStageEl = document.querySelector('.hero-bus-stage');
    const heroScrollCueEl = document.getElementById('heroScrollCue');
    const heroBusAngleEl = document.getElementById('heroBusAngle');
    let lastReportedDeg = -1;
    let lastCueRotated = false;

    function updateTrackOffsets() {
        if (solutionsTrackEl) {
            const rect = solutionsTrackEl.getBoundingClientRect();
            solutionsTop = Math.max(300, rect.top + window.scrollY - 80);
        }
        if (heroBusStageEl) {
            const stageRect = heroBusStageEl.getBoundingClientRect();
            heroStageHeight = stageRect.height || 240;
            heroStageDocCenterY = stageRect.top + window.scrollY + (heroStageHeight * 0.5);
        }
    }
    updateTrackOffsets();
    window.addEventListener('resize', updateTrackOffsets);
    window.addEventListener('load', updateTrackOffsets);

    for (let i = 1; i <= TOTAL_BUS_FRAMES; i++) {
        const img = new Image();
        const pad = String(i).padStart(2, '0');
        img.src = `/home/assets/bus_side_to_top_30_frames/frame_${pad}.webp`;
        img.onload = () => {
            busFramesLoaded++;
        };
        busFrames.push(img);
    }

    function render() {
        // Smooth lerp scroll & mouse
        scrollY += (targetScrollY - scrollY) * 0.08;
        mouse.x += (mouse.targetX - mouse.x) * 0.05;
        mouse.y += (mouse.targetY - mouse.y) * 0.05;

        // Clear canvas
        ctx.clearRect(0, 0, width, height);

        // ----------------------------------------------------------------------
        // 3D Bus Scroll-Driven Frame Engine (bus_side_to_top_30_frames)
        // 1. From Hero (scrollY=0) to Stop 1 (scrollY=solutionsTop):
        //    Rotates from Side View (frame 01) to Top View (frame 30), and moves
        //    from the right side to the middle.
        //    At Stop 1 Section, it is ALREADY in Top View!
        // 2. Across Stop 1 through Stop 3 (scrollY > solutionsTop):
        //    Stays in Top View, and as you scroll down it ZOOMS OUT SLOWLY and GENTLY FADES.
        // ----------------------------------------------------------------------
        const isDesktop = width > 1024;
        let targetBusFrameFloat = 0;
        let targetBusZoom = 1.0;
        let targetBusAlpha = 1.0;
        let rotationPct = 0;

        let liveStageScreenCenterY = heroStageDocCenterY - window.scrollY;
        if (isDesktop) {
            if (scrollY <= solutionsTop) {
                // Phase 1 (Desktop): Rotating from Side Profile to Top View on the way to Stop 1
                rotationPct = Math.min(1, Math.max(0, scrollY / Math.max(1, solutionsTop)));
                targetBusFrameFloat = rotationPct * (TOTAL_BUS_FRAMES - 1);
                targetBusZoom = 1.0;
                targetBusAlpha = 1.0;
            } else {
                // Phase 2 (Desktop): Across Stop 1 through Stop 3 in middle window
                rotationPct = 1.0;
                targetBusFrameFloat = TOTAL_BUS_FRAMES - 1;

                const totalSolutionsDistance = solutionsTrackEl
                    ? Math.max(1600, solutionsTrackEl.offsetHeight - window.innerHeight)
                    : Math.max(1600, window.innerHeight * 2.0);

                const solutionsScroll = Math.max(0, scrollY - solutionsTop);
                const solutionsPct = Math.min(1, Math.max(0, solutionsScroll / totalSolutionsDistance));

                targetBusZoom = 1.0 - (solutionsPct * 0.72);
                targetBusAlpha = Math.max(0, 1.0 - Math.pow(solutionsPct, 1.5) * 1.0);
            }
        } else {
            // Mobile / Portrait (<= 1024px): Pixel-lock the 3D bus center to .hero-bus-stage
            // in the live viewport so fast touch scrolling never lags onto 01/02/03 cards.
            if (heroBusStageEl) {
                const sr = heroBusStageEl.getBoundingClientRect();
                heroStageHeight = sr.height || heroStageHeight;
                liveStageScreenCenterY = sr.top + (heroStageHeight * 0.5);
                heroStageDocCenterY = liveStageScreenCenterY + window.scrollY;
            }
            const rotateSpan = Math.max(200, heroStageDocCenterY - 84);
            rotationPct = Math.min(1, Math.max(0, window.scrollY / rotateSpan));
            targetBusFrameFloat = rotationPct * (TOTAL_BUS_FRAMES - 1);
            targetBusZoom = 1.0 - (rotationPct * 0.14);

            const navFade = Math.min(1, Math.max(0, (liveStageScreenCenterY - 56) / Math.max(110, height * 0.22)));
            targetBusAlpha = navFade;
        }

        // Smooth lerps
        currentBusFrameFloat += (targetBusFrameFloat - currentBusFrameFloat) * 0.22;
        currentBusZoom += (targetBusZoom - currentBusZoom) * 0.18;
        currentBusAlpha += (targetBusAlpha - currentBusAlpha) * 0.18;

        const currentFrameIndex = Math.min(TOTAL_BUS_FRAMES - 1, Math.max(0, Math.round(currentBusFrameFloat)));

        // Sync Hero telemetry scroll cue with live 3D vehicle pitch angle (00° -> 90°)
        if (heroBusAngleEl || heroScrollCueEl) {
            const deg = Math.min(90, Math.max(0, Math.round((currentBusFrameFloat / (TOTAL_BUS_FRAMES - 1)) * 90)));
            if (heroBusAngleEl && deg !== lastReportedDeg) {
                lastReportedDeg = deg;
                const phase = deg < 15 ? 'PROFILE' : deg < 75 ? 'ORBIT' : 'TOP VIEW';
                heroBusAngleEl.textContent = `${String(deg).padStart(2, '0')}\u00B0 ${phase}`;
            }
            if (heroScrollCueEl) {
                const isRotated = rotationPct >= 0.88;
                if (isRotated !== lastCueRotated) {
                    lastCueRotated = isRotated;
                    heroScrollCueEl.classList.toggle('is-rotated', isRotated);
                }
            }
        }

        // Determine bus position on screen
        let busCenterX = width * 0.50;
        let busCenterY = height * 0.50;

        if (isDesktop) {
            // Desktop: In hero, stays on the side (right side of screen)
            const sideX = width * 0.73;
            const sideY = height * 0.50;
            // As user scrolls down, glides smoothly to the middle window between timeline and card
            const middleX = width * 0.47;
            const middleY = height * 0.50;

            busCenterX = sideX * (1 - rotationPct) + middleX * rotationPct;
            busCenterY = sideY * (1 - rotationPct) + middleY * rotationPct;
        } else {
            // Mobile / Portrait: Keep bus anchored 1:1 inside .hero-bus-stage
            busCenterX = width * 0.50;
            busCenterY = liveStageScreenCenterY;
        }

        // Subtle mouse parallax for 3D depth (desktop only)
        if (isDesktop) {
            const parallaxX = (mouse.x - width / 2) * 0.015;
            const parallaxY = (mouse.y - height / 2) * 0.015;
            busCenterX += parallaxX;
            busCenterY += parallaxY;
        }

        // Size of the bus: scaled by zoom factor
        const baseBusSize = isDesktop
            ? Math.min(width * 0.56, height * 0.78, 860)
            : Math.min(width * 0.76, Math.max(185, heroStageHeight * 1.12), height * 0.34, 330);

        const busSize = baseBusSize * currentBusZoom;

        // Guard mobile/portrait against any residual canvas overlap onto the 01/02/03 cards
        let renderAlpha = currentBusAlpha;
        if (!isDesktop && scrollyCardsViewportEl && renderAlpha > 0) {
            const cardsTop = scrollyCardsViewportEl.getBoundingClientRect().top;
            const busBottom = busCenterY + (busSize * 0.42);
            if (busBottom > cardsTop - 8) {
                const clearance = Math.max(0, Math.min(1, (cardsTop + 36 - busBottom) / 44));
                renderAlpha *= clearance;
            }
        }

        // Draw Ground Contact Glow
        ctx.save();
        ctx.globalAlpha = renderAlpha;

        // Ambient radial storm-mist glow under vehicle
        const glowRadius = busSize * 0.46;
        const glowGrad = ctx.createRadialGradient(
            busCenterX, busCenterY + (busSize * 0.16), Math.max(2, 10 * currentBusZoom),
            busCenterX, busCenterY + (busSize * 0.16), glowRadius
        );
        glowGrad.addColorStop(0, 'rgba(136, 154, 176, 0.36)');
        glowGrad.addColorStop(0.5, 'rgba(35, 85, 178, 0.12)');
        glowGrad.addColorStop(1, 'rgba(35, 85, 178, 0)');
        ctx.fillStyle = glowGrad;
        ctx.beginPath();
        ctx.arc(busCenterX, busCenterY + (busSize * 0.16), glowRadius, 0, Math.PI * 2);
        ctx.fill();

        // Draw the 3D bus image frame (with fallback to frame 0 while loading)
        if (renderAlpha > 0.005) {
            let imgToDraw = busFrames[currentFrameIndex];
            if (!imgToDraw || !imgToDraw.complete || imgToDraw.naturalWidth === 0) {
                imgToDraw = busFrames[0];
            }
            if (imgToDraw && imgToDraw.complete && imgToDraw.naturalWidth > 0) {
                ctx.drawImage(
                    imgToDraw,
                    busCenterX - (busSize / 2),
                    busCenterY - (busSize / 2),
                    busSize,
                    busSize
                );
            }
        }
        ctx.restore();

        requestAnimationFrame(render);
    }
    render();
})();

// 4. Pinned Scrollytelling Engine: "The Connected Transit Route"
// When scrolling down, stage pins & transit line fills in real-time!
(function setupScrollytelling() {
    const track = document.getElementById('solutions');
    const timeline = document.querySelector('.scrolly-route-timeline');
    const progressLine = document.getElementById('scrollyRouteProgress');
    const movingNode = document.getElementById('scrollyMovingNode');
    const cards = [
        document.getElementById('scrollyCard0'),
        document.getElementById('scrollyCard1'),
        document.getElementById('scrollyCard2')
    ];
    const nodes = [
        document.getElementById('scrollyNode0'),
        document.getElementById('scrollyNode1'),
        document.getElementById('scrollyNode2')
    ];

    if (!track || !progressLine || !movingNode || !cards[0]) return;

    let activeStep = 0;

    function getRailMetrics() {
        const h = timeline ? timeline.clientHeight : 380;
        const startY = 16; // Center of Stop 1 bullet
        const endY = h - 16; // Center of Stop 3 bullet
        const length = endY - startY;
        return { startY, endY, length };
    }

    function onScroll() {
        if (window.innerWidth <= 1024) return;

        const rect = track.getBoundingClientRect();
        const startOffset = 95;
        const totalDistance = rect.height - window.innerHeight;
        const { startY, length } = getRailMetrics();

        if (rect.top <= startOffset && rect.bottom >= window.innerHeight) {
            const scrolled = startOffset - rect.top;
            const pct = Math.max(0, Math.min(1, scrolled / totalDistance));

            progressLine.style.height = (pct * length) + 'px';
            movingNode.style.top = (startY + (pct * length)) + 'px';

            let step = 0;
            if (pct < 0.33) {
                step = 0;
            } else if (pct < 0.67) {
                step = 1;
            } else {
                step = 2;
            }

            if (step !== activeStep) {
                activeStep = step;
                updateStepUI(step);
            }
        } else if (rect.top > startOffset) {
            progressLine.style.height = '0px';
            movingNode.style.top = startY + 'px';
            if (activeStep !== 0) {
                activeStep = 0;
                updateStepUI(0);
            }
        } else if (rect.bottom < window.innerHeight) {
            progressLine.style.height = length + 'px';
            movingNode.style.top = (startY + length) + 'px';
            if (activeStep !== 2) {
                activeStep = 2;
                updateStepUI(2);
            }
        }
    }

    function updateStepUI(step) {
        cards.forEach((card, i) => {
            if (card) card.classList.toggle('is-active', i === step);
        });
        nodes.forEach((node, i) => {
            if (node) node.classList.toggle('is-active', i === step);
        });
    }

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    window.jumpToScrollyStep = function(stepIndex) {
        const rect = track.getBoundingClientRect();
        const startY = window.scrollY + rect.top - 95;
        const totalDistance = track.offsetHeight - window.innerHeight;
        const targetOffsets = [0, 0.5, 1.0];
        const targetY = startY + (totalDistance * targetOffsets[stepIndex]);

        if (typeof window.btSmoothScrollTo === 'function' && window.innerWidth > 1024) {
            window.btSmoothScrollTo(targetY);
        } else {
            window.scrollTo({
                top: targetY,
                behavior: 'smooth'
            });
        }
    };

    document.getElementById('heroScrollCue')?.addEventListener('click', () => {
        window.jumpToScrollyStep(0);
    });
    document.querySelectorAll('[data-scrolly-step]').forEach((node) => {
        node.addEventListener('click', () => {
            const idx = Number(node.getAttribute('data-scrolly-step') || 0);
            window.jumpToScrollyStep(idx);
        });
    });
})();

// 4b. Velocity-Damped Silky Wheel Scroll + Architectural Section Reveals
// Keeps users from accidentally flicking past 3D vehicle rotation & converging clouds
(function setupModernScrollChoreography() {
    const prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // 1. Velocity-Damped Wheel Inertia (Desktop >= 1024px)
    if (!prefersReduced) {
        let currentScroll = window.scrollY;
        let targetScroll = window.scrollY;
        let lastProgrammaticY = window.scrollY;
        let rafId = null;

        const maxScrollY = () => Math.max(0, document.documentElement.scrollHeight - window.innerHeight);

        function tickScroll() {
            const diff = targetScroll - currentScroll;
            if (Math.abs(diff) < 0.35) {
                currentScroll = targetScroll;
                lastProgrammaticY = currentScroll;
                document.documentElement.style.setProperty('--bt-scroll-skew', '0deg');
                window.scrollTo(0, currentScroll);
                rafId = null;
                return;
            }
            const skew = Math.max(-0.85, Math.min(0.85, diff * 0.0055));
            document.documentElement.style.setProperty('--bt-scroll-skew', `${skew.toFixed(3)}deg`);
            currentScroll += diff * 0.11;
            lastProgrammaticY = currentScroll;
            window.scrollTo(0, currentScroll);
            rafId = requestAnimationFrame(tickScroll);
        }

        window.btSmoothScrollTo = function(destY) {
            targetScroll = Math.max(0, Math.min(maxScrollY(), destY));
            if (!rafId) {
                currentScroll = window.scrollY;
                rafId = requestAnimationFrame(tickScroll);
            }
        };

        window.addEventListener('wheel', (e) => {
            if (window.innerWidth <= 1024) return;
            if (e.ctrlKey || e.metaKey) return; // Never block pinch-zoom
            if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; // Allow horizontal scroll
            const modal = document.getElementById('loginModal');
            if (modal && modal.classList.contains('is-open')) return;
            if (e.target && e.target.closest('textarea')) return;

            e.preventDefault();

            if (!rafId) {
                currentScroll = window.scrollY;
                targetScroll = window.scrollY;
            }

            // Cap aggressive mouse-wheel flick impulses so users glide smoothly through 3D frames & clouds
            let deltaPx = e.deltaY;
            if (e.deltaMode === 1) deltaPx *= 32;
            else if (e.deltaMode === 2) deltaPx *= window.innerHeight;

            const dampedImpulse = Math.max(-95, Math.min(95, deltaPx * 0.72));
            targetScroll = Math.max(0, Math.min(maxScrollY(), targetScroll + dampedImpulse));

            if (!rafId) {
                rafId = requestAnimationFrame(tickScroll);
            }
        }, { passive: false });

        window.addEventListener('scroll', () => {
            if (!rafId) {
                currentScroll = window.scrollY;
                targetScroll = window.scrollY;
                lastProgrammaticY = window.scrollY;
            } else if (Math.abs(window.scrollY - lastProgrammaticY) > 28) {
                // External scroll (scrollbar drag, Find, PageUp/Down): yield immediately
                cancelAnimationFrame(rafId);
                rafId = null;
                document.documentElement.style.setProperty('--bt-scroll-skew', '0deg');
                currentScroll = window.scrollY;
                targetScroll = window.scrollY;
                lastProgrammaticY = window.scrollY;
            }
        }, { passive: true });
    }

    // 2. Architectural .is-inview Reveals & Tabular Metric Roll-Up
    const revealTargets = Array.from(document.querySelectorAll('.case-study-section, .clients-section, .driver-download-band, .avail-section'));
    let countersRan = false;

    function animateStatCounters() {
        if (countersRan || prefersReduced) return;
        countersRan = true;
        const els = document.querySelectorAll('.stat-number[data-count]');
        const duration = 750;
        const start = performance.now();

        function step(now) {
            const p = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - p, 3);
            els.forEach((el) => {
                const target = parseFloat(el.dataset.count);
                const decimals = parseInt(el.dataset.decimals || '0', 10);
                const pad = parseInt(el.dataset.pad || '0', 10);
                const suffix = el.dataset.suffix || '';
                const val = target * eased;
                let text = decimals > 0 ? val.toFixed(decimals) : String(Math.round(val));
                if (pad > 0) text = text.padStart(pad, '0');
                el.textContent = text + suffix;
            });
            if (p < 1) requestAnimationFrame(step);
        }
        requestAnimationFrame(step);
    }

    if (prefersReduced || typeof IntersectionObserver === 'undefined') {
        revealTargets.forEach((el) => el.classList.add('is-inview'));
        return;
    }

    function revealEl(el) {
        if (el.classList.contains('is-inview')) return;
        el.classList.add('is-inview');
        if (el.id === 'case-study') {
            animateStatCounters();
        }
    }

    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                revealEl(entry.target);
                observer.unobserve(entry.target);
            }
        });
    }, { threshold: 0.14 });

    revealTargets.forEach((el) => observer.observe(el));

    // Guarantee reveal if user drags scrollbar rapidly past or loads mid-page
    function sweepVisibleTargets() {
        const triggerY = window.innerHeight * 0.88;
        revealTargets.forEach((el) => {
            if (!el.classList.contains('is-inview') && el.getBoundingClientRect().top <= triggerY) {
                revealEl(el);
                observer.unobserve(el);
            }
        });
    }
    window.addEventListener('scroll', sweepVisibleTargets, { passive: true });
    sweepVisibleTargets();

    // 3. Smooth Anchor Navigation & Driver APK Scroll Progress Choreography
    document.querySelectorAll('a[data-smooth-anchor]').forEach((anchor) => {
        anchor.addEventListener('click', (evt) => {
            const href = anchor.getAttribute('href') || '';
            if (!href.startsWith('#') || href.length < 2) return;
            const target = document.querySelector(href);
            if (!target) return;
            evt.preventDefault();
            const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - 76);
            if (typeof window.btSmoothScrollTo === 'function' && window.innerWidth > 1024) {
                window.btSmoothScrollTo(top);
            } else {
                window.scrollTo({ top, behavior: prefersReduced ? 'auto' : 'smooth' });
            }
        });
    });

    const apkBand = document.getElementById('driver-apk');
    const horizFill = document.getElementById('driverHorizFill');
    const horizCaption = document.getElementById('driverHorizCaption');
    const horizTabs = apkBand ? Array.from(apkBand.querySelectorAll('.driver-horiz-tab[data-apk-step]')) : [];
    const phoneStage = document.getElementById('driverPhoneStage');
    const phoneStagePill = document.getElementById('phoneStagePill');
    const phoneInstallFill = document.getElementById('phoneInstallFill');
    const phoneInstallPct = document.getElementById('phoneInstallPct');
    const phonePanes = apkBand ? Array.from(apkBand.querySelectorAll('.phone-screen-pane[data-phone-pane]')) : [];

    const APK_CAPTIONS = [
        'Open DriverBusTracker.apk on the unit\u2019s Android phone and allow install.',
        'Scan the bus unit QR code or sign in to auto-connect to your operator fleet.',
        'Broadcasts live route telemetry every 5s and automatically ends duty after cutoff.'
    ];

    const apkStickyEl = apkBand ? apkBand.querySelector('.driver-apk-sticky') : null;
    let hoverTiltX = 0;
    let hoverTiltY = 0;
    let lastActiveStep = -1;

    function getDriverStickyMetrics() {
        const vh = window.innerHeight;
        const isDesktop = window.innerWidth > 1024;
        const stickyTop = isDesktop ? vh * 0.13 : (window.innerWidth <= 640 ? 56 : 64);
        const stickyH = apkStickyEl ? apkStickyEl.offsetHeight : (vh - stickyTop);
        const bandH = apkBand ? apkBand.offsetHeight : vh * 2;
        const travel = Math.max(1, bandH - stickyH);
        return { vh, isDesktop, stickyTop, travel };
    }

    function syncDriverPhoneStage() {
        if (!apkBand) return;
        const rect = apkBand.getBoundingClientRect();
        const { vh, isDesktop, stickyTop, travel } = getDriverStickyMetrics();

        const ruleProgress = Math.max(0, Math.min(1, (vh * 0.92 - rect.top) / Math.max(1, vh * 0.45)));
        const progress = Math.max(0, Math.min(1, (stickyTop - rect.top) / travel));

        // Scroll-driven 3D device tilt: starts tilted cleanly in 3D space -> levels straight-on
        const tiltBaseX = isDesktop ? (1 - progress) * 14 - progress * 2 : (1 - progress) * 7;
        const tiltBaseY = isDesktop ? (1 - progress) * -20 + progress * 3 : (1 - progress) * -9;
        const phoneScale = isDesktop ? 0.92 + progress * 0.08 : 0.95 + progress * 0.05;
        const shadowShift = (tiltBaseY / 20) * -10;

        // QR scanbeam oscillation during Phase 02
        const scanNorm = Math.max(0, Math.min(1, (progress - 0.34) / 0.34));
        const scanY = 14 + ((Math.sin(scanNorm * Math.PI * 2 - Math.PI / 2) + 1) * 0.5) * 72;

        // Install meter during Phase 01
        const installPct = Math.round(28 + Math.min(1, progress / 0.34) * 72);

        // Subtle corridor map pan during Phase 03
        const mapNorm = Math.max(0, Math.min(1, (progress - 0.68) / 0.32));
        const mapPanX = (0.5 - mapNorm) * 10;

        apkBand.style.setProperty('--apk-rule-progress', ruleProgress.toFixed(3));
        apkBand.style.setProperty('--apk-lead-shift', `${((1 - ruleProgress) * 16).toFixed(1)}px`);
        apkBand.style.setProperty('--apk-arrow-y', `${(Math.sin(progress * Math.PI * 2) * 2.5).toFixed(1)}px`);
        apkBand.style.setProperty('--apk-tilt-x', `${(tiltBaseX + hoverTiltX).toFixed(2)}deg`);
        apkBand.style.setProperty('--apk-tilt-y', `${(tiltBaseY + hoverTiltY).toFixed(2)}deg`);
        apkBand.style.setProperty('--apk-phone-scale', phoneScale.toFixed(3));
        apkBand.style.setProperty('--apk-shadow-x', `${shadowShift.toFixed(1)}px`);
        apkBand.style.setProperty('--apk-scan-y', `${scanY.toFixed(1)}%`);
        apkBand.style.setProperty('--apk-map-pan', `${mapPanX.toFixed(1)}px`);

        if (horizFill) horizFill.style.width = `${Math.round((0.12 + progress * 0.88) * 100)}%`;
        if (phoneInstallFill) phoneInstallFill.style.width = `${installPct}%`;
        if (phoneInstallPct) phoneInstallPct.textContent = `${installPct}%`;

        const activeStep = progress >= 0.68 ? 2 : progress >= 0.34 ? 1 : 0;
        if (activeStep !== lastActiveStep) {
            lastActiveStep = activeStep;
            horizTabs.forEach((tabEl, idx) => {
                const on = idx === activeStep;
                tabEl.classList.toggle('is-active', on);
                tabEl.setAttribute('aria-selected', on ? 'true' : 'false');
            });
            phonePanes.forEach((paneEl, idx) => {
                paneEl.classList.toggle('is-active', idx === activeStep);
            });
            if (phoneStagePill) {
                phoneStagePill.textContent = `STEP ${String(activeStep + 1).padStart(2, '0')}`;
            }
            if (horizCaption && APK_CAPTIONS[activeStep]) {
                horizCaption.textContent = APK_CAPTIONS[activeStep];
            }
        }
    }

    if (apkBand) {
        window.addEventListener('scroll', syncDriverPhoneStage, { passive: true });
        window.addEventListener('resize', syncDriverPhoneStage, { passive: true });

        if (phoneStage) {
            phoneStage.addEventListener('mousemove', (e) => {
                if (window.innerWidth <= 1024) return;
                const r = phoneStage.getBoundingClientRect();
                const nx = (e.clientX - r.left) / Math.max(1, r.width) - 0.5;
                const ny = (e.clientY - r.top) / Math.max(1, r.height) - 0.5;
                hoverTiltX = -ny * 8;
                hoverTiltY = nx * 10;
                syncDriverPhoneStage();
            });
            phoneStage.addEventListener('mouseleave', () => {
                hoverTiltX = 0;
                hoverTiltY = 0;
                syncDriverPhoneStage();
            });
        }

        horizTabs.forEach((tabEl) => {
            tabEl.addEventListener('click', () => {
                const idx = Number(tabEl.getAttribute('data-apk-step') || 0);
                const { isDesktop, stickyTop, travel } = getDriverStickyMetrics();
                const bandTop = apkBand.getBoundingClientRect().top + window.scrollY;
                const targetOffsets = [0.06, 0.50, 0.94];
                const targetY = bandTop - stickyTop + travel * targetOffsets[idx];
                if (typeof window.btSmoothScrollTo === 'function' && isDesktop) {
                    window.btSmoothScrollTo(targetY);
                } else {
                    window.scrollTo({ top: Math.max(0, targetY), behavior: prefersReduced ? 'auto' : 'smooth' });
                }
            });
        });

        syncDriverPhoneStage();
    }
})();

// 5. Flagship Case Study & Modern Transit Operators: Top-Down Converging Clouds
// Adaptive GPU-tiered WebGL cloud curtain (optimized for mobile, tablets, and low-end PCs):
// - Automatic low / medium / high tiering (scaled framebuffer, octaves, single/dual layers, FPS cap)
// - Shader bounding-box early-out before FBM + zero inner-loop pow()
// - Demand-driven RAF loop (0% GPU/CPU when out of view or background tab) + adaptive downscaling
(function setupCaseStudyClouds() {
    function init() {
        const container = document.getElementById('caseStudyClouds');
        const caseSection = document.getElementById('case-study');
        const clientsSection = document.getElementById('clients');
        if (!container || !caseSection) return;

        function enableCssFallback() {
            container.innerHTML = '';
            container.classList.add('is-css-fallback');
        }

        if (typeof THREE === 'undefined') {
            window.addEventListener('load', init, { once: true });
            return;
        }

        let width = window.innerWidth;
        let height = window.innerHeight;
        const prefersReduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
        const saveData = !!(navigator.connection && navigator.connection.saveData);
        const cores = navigator.hardwareConcurrency || 4;
        const mem = navigator.deviceMemory || 4;
        const isTouch = (navigator.maxTouchPoints || 0) > 0 || !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        const isLikelyLowPower = saveData || width <= 640 || cores <= 4 || mem <= 4 || (isTouch && width <= 1024);

        let renderer = null;
        try {
            renderer = new THREE.WebGLRenderer({
                alpha: true,
                premultipliedAlpha: false,
                antialias: false,
                depth: false,
                stencil: false,
                preserveDrawingBuffer: false,
                powerPreference: isLikelyLowPower ? 'low-power' : 'default'
            });
        } catch (err) {
            enableCssFallback();
            return;
        }

        const gl = renderer.getContext();
        if (!gl) {
            enableCssFallback();
            return;
        }

        // Detect software WebGL renderers or legacy low-end integrated GPUs
        let isSoftwareOrLegacyGpu = false;
        try {
            const dbg = gl.getExtension('WEBGL_debug_renderer_info');
            const gpuStr = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
            if (/swiftshader|llvmpipe|software|microsoft basic|mesa.*soft|intel.*hd graphics [2345]\d\d/i.test(gpuStr)) {
                isSoftwareOrLegacyGpu = true;
            }
        } catch (err) {}

        // Choose GPU shader & framebuffer tier
        const tier = (isSoftwareOrLegacyGpu || saveData || width <= 640 || cores <= 4 || mem <= 4 || (isTouch && width <= 1024))
            ? 'low'
            : (width <= 1024 || isTouch || cores <= 6 || mem <= 8)
                ? 'medium'
                : 'high';

        const TIER_PROFILES = {
            low: {
                renderScale: isSoftwareOrLegacyGpu ? 0.30 : 0.40,
                minScale: 0.25,
                fbmOctaves: 3,
                dualLayers: 0,
                farSunTap: 0,
                edgeOctaves: 1,
                precision: 'mediump',
                activeFps: 30,
                idleFps: 10
            },
            medium: {
                renderScale: 0.56,
                minScale: 0.34,
                fbmOctaves: 4,
                dualLayers: 1,
                farSunTap: 0,
                edgeOctaves: 2,
                precision: 'mediump',
                activeFps: 45,
                idleFps: 15
            },
            high: {
                renderScale: 0.72,
                minScale: 0.42,
                fbmOctaves: 4,
                dualLayers: 1,
                farSunTap: 1,
                edgeOctaves: 2,
                precision: 'highp',
                activeFps: 60,
                idleFps: 24
            }
        };

        const perf = Object.assign({}, TIER_PROFILES[tier]);
        let currentRenderScale = perf.renderScale;

        function applyRenderBufferSize() {
            const bufW = Math.max(160, Math.round(width * currentRenderScale));
            const bufH = Math.max(160, Math.round(height * currentRenderScale));
            renderer.setPixelRatio(1);
            renderer.setSize(bufW, bufH, false);
        }

        renderer.setClearColor(0x000000, 0);
        applyRenderBufferSize();
        container.appendChild(renderer.domElement);

        let contextLost = false;
        renderer.domElement.addEventListener('webglcontextlost', (e) => {
            e.preventDefault();
            contextLost = true;
            enableCssFallback();
        }, false);

        const scene = new THREE.Scene();
        const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

        // Responsive cloud thickness & density (lighter airy wisps on mobile, rich volumetric on desktop)
        const state = {
            closing: 0.0,
            targetClosing: 0.0,
            speed: 0.0, // Inward Billow Speed = 0
            turbulence: 0.70,
            density: 0.90,
            fluffiness: 0.75,
            scale: 1.0,
            shadow: 0.58,
            maxClosing: 0.88,
            maxContainerAlpha: 1.0,
            colors: {
                litColor: [0.96, 0.98, 1.00],    // Cool overcast peak highlight
                midColor: [0.80, 0.85, 0.91],    // Overcast steel-mist midtones
                shadowColor: [0.53, 0.60, 0.69], // Storm fog depth shadows (#889AB0)
                rimColor: [0.98, 0.99, 1.00]     // Crisp daylight cloud rim
            }
        };

        function getResponsiveCloudConfig(w) {
            if (w <= 640) {
                return {
                    density: 0.80,
                    turbulence: 0.52,
                    fluffiness: 0.72,
                    scale: 1.32,
                    shadow: 0.28,
                    maxClosing: 0.88,
                    maxContainerAlpha: 0.56
                };
            }
            if (w <= 1024) {
                return {
                    density: 0.84,
                    turbulence: 0.60,
                    fluffiness: 0.74,
                    scale: 1.18,
                    shadow: 0.38,
                    maxClosing: 0.88,
                    maxContainerAlpha: 0.72
                };
            }
            return {
                density: 0.90,
                turbulence: 0.70,
                fluffiness: 0.75,
                scale: 1.0,
                shadow: 0.58,
                maxClosing: 0.88,
                maxContainerAlpha: 1.0
            };
        }

        Object.assign(state, getResponsiveCloudConfig(width));

        const vertexShader = `
            varying vec2 vUv;
            void main() {
                vUv = uv;
                gl_Position = vec4(position, 1.0);
            }
        `;

        const fragmentShader = `
            precision ${perf.precision} float;
            #define FBM_OCTAVES ${perf.fbmOctaves}
            #define DUAL_LAYERS ${perf.dualLayers}
            #define FAR_SUN_TAP ${perf.farSunTap}
            #define EDGE_OCTAVES ${perf.edgeOctaves}

            varying vec2 vUv;

            uniform vec2 uResolution;
            uniform float uTime;
            uniform float uFlowTime;
            uniform float uClosing;
            uniform float uTurbulence;
            uniform float uDensity;
            uniform float uFluffiness;
            uniform float uScale;
            uniform float uShadow;
            uniform vec3 uLitColor;
            uniform vec3 uMidColor;
            uniform vec3 uShadowColor;
            uniform vec3 uRimColor;

            #ifdef GL_FRAGMENT_PRECISION_HIGH
            highp float hash(highp vec3 p) {
                p = fract(p * vec3(0.1031, 0.1030, 0.0973));
                p += dot(p, p.yzx + 19.19);
                return fract((p.x + p.y) * p.z);
            }
            #else
            float hash(vec3 p) {
                p = fract(p * vec3(0.1031, 0.1030, 0.0973));
                p = fract(p + dot(p, p.yzx + 13.37));
                return fract((p.x + p.y) * p.z);
            }
            #endif

            float noise(vec3 p) {
                vec3 i = floor(p);
                vec3 f = fract(p);
                f = f * f * (3.0 - 2.0 * f);

                return mix(
                    mix(mix(hash(i + vec3(0.0,0.0,0.0)), hash(i + vec3(1.0,0.0,0.0)), f.x),
                        mix(hash(i + vec3(0.0,1.0,0.0)), hash(i + vec3(1.0,1.0,0.0)), f.x), f.y),
                    mix(mix(hash(i + vec3(0.0,0.0,1.0)), hash(i + vec3(1.0,0.0,1.0)), f.x),
                        mix(hash(i + vec3(0.0,1.0,1.0)), hash(i + vec3(1.0,1.0,1.0)), f.x), f.y),
                    f.z
                );
            }

            const mat3 m3 = mat3(
                 0.00,  0.80,  0.60,
                -0.80,  0.36, -0.48,
                -0.60, -0.48,  0.64
            );

            // Fast Cumulus FBM (Tiered octaves, zero pow() inside loop)
            float cumulusFbm(vec3 p, float fluff) {
                float val = 0.0;
                float amp = 0.54;
                float ampDecay = mix(0.46, 0.53, fluff);
                float billowMix = 0.55 * fluff;

                for (int i = 0; i < FBM_OCTAVES; i++) {
                    float n = noise(p);
                    float billow = 1.0 - abs(n * 2.0 - 1.0);
                    billow = billow * (0.62 + 0.38 * billow);
                    float layer = mix(n, billow, billowMix);

                    val += amp * layer;
                    p = m3 * p * 2.03;
                    amp *= ampDecay;
                }
                return val;
            }

            float sampleCloudFront(vec2 isoP, float screenX, float side, float depthScale, float layerSeed) {
                float reach = mix(-0.88, 0.48, uClosing);
                float signedCoord = side * screenX;

                // Bounding reject BEFORE any noise or FBM evaluation (skips open sky pixels)
                if ((reach + 0.46 * uTurbulence) - signedCoord <= -0.38) {
                    return 0.0;
                }

                float edgeWave = (noise(vec3(isoP.y * 1.4 / uScale, uFlowTime * 0.18, layerSeed)) - 0.5) * 0.55 * uTurbulence;
                #if EDGE_OCTAVES > 1
                edgeWave += (noise(vec3(isoP.y * 3.1 / uScale, uFlowTime * 0.30, layerSeed + 7.0)) - 0.5) * 0.28 * uTurbulence;
                #endif

                float distInsideFront = (reach + edgeWave) - signedCoord;
                float frontEnvelope = smoothstep(-0.38, 0.42, distInsideFront);
                if (frontEnvelope <= 0.002) {
                    return 0.0;
                }

                vec2 q = isoP * (1.85 / uScale) * depthScale;
                q.x += side * (uFlowTime * 0.28 * depthScale);

                vec3 warpCoord = vec3(q * 0.75, uTime * 0.04 + layerSeed);
                vec2 warp = vec2(
                    noise(warpCoord) - 0.5,
                    noise(warpCoord + vec3(17.3, 9.1, 4.2)) - 0.5
                ) * (0.45 * uTurbulence);

                vec3 samplePos = vec3(q + warp, uTime * 0.035 + layerSeed);
                float fbmVal = cumulusFbm(samplePos, uFluffiness);

                float threshold = mix(0.64, 0.28, uDensity * frontEnvelope);
                float rawHeight = smoothstep(threshold, threshold + 0.36, fbmVal) * frontEnvelope;
                if (rawHeight <= 0.001) {
                    return 0.0;
                }

                return sqrt(rawHeight) * (0.68 + 0.32 * rawHeight);
            }

            vec2 evaluateCloudField(vec2 isoP, float screenX) {
                #if DUAL_LAYERS > 0
                float leftLow  = sampleCloudFront(isoP, screenX, -1.0, 1.15, 1.1) * 0.75;
                float leftHigh = sampleCloudFront(isoP + vec2(0.06, -0.03), screenX, -1.0, 0.82, 5.7);
                float hLeft = max(leftLow, leftHigh);

                float rightLow  = sampleCloudFront(isoP, screenX, 1.0, 1.12, 13.4) * 0.75;
                float rightHigh = sampleCloudFront(isoP + vec2(-0.06, 0.04), screenX, 1.0, 0.80, 21.9);
                float hRight = max(rightLow, rightHigh);
                #else
                float hLeft  = sampleCloudFront(isoP + vec2(0.03, -0.02), screenX, -1.0, 0.90, 5.7);
                float hRight = sampleCloudFront(isoP + vec2(-0.03, 0.02), screenX, 1.0, 0.88, 21.9);
                #endif

                return vec2(hLeft, hRight);
            }

            void main() {
                // Early vertical feather exit for top/bottom margins
                float vFade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
                if (vFade <= 0.002) {
                    gl_FragColor = vec4(0.0);
                    return;
                }

                vec2 p = vUv * 2.0 - 1.0;
                float aspect = uResolution.x / max(1.0, uResolution.y);
                vec2 worldP = vec2(p.x * min(1.0, aspect), p.y / max(1.0, aspect));

                vec2 heights = evaluateCloudField(worldP, p.x);
                float hLeft = heights.x;
                float hRight = heights.y;

                float combinedHeight = max(hLeft, hRight) + min(hLeft, hRight) * 0.35;
                combinedHeight = clamp(combinedHeight, 0.0, 1.0);

                if (combinedHeight <= 0.002) {
                    gl_FragColor = vec4(0.0);
                    return;
                }

                vec2 sunOffset = normalize(vec2(-0.65, 0.75)) * (0.038 * uScale);
                vec2 hNear = evaluateCloudField(worldP + sunOffset, p.x);
                float heightTowardsSun = max(hNear.x, hNear.y) + min(hNear.x, hNear.y) * 0.35;

                float slope = (combinedHeight - heightTowardsSun) * 3.8;
                #if FAR_SUN_TAP > 0
                vec2 hFar = evaluateCloudField(worldP + sunOffset * 2.6, p.x);
                float heightTowardsSunFar = max(hFar.x, hFar.y) + min(hFar.x, hFar.y) * 0.35;
                float occlusion = max(0.0, heightTowardsSun - combinedHeight) * 2.8
                                + max(0.0, heightTowardsSunFar - combinedHeight) * 1.9;
                #else
                float occlusion = max(0.0, heightTowardsSun - combinedHeight) * 3.5;
                #endif

                float seamOverlap = hLeft * hRight;
                occlusion += seamOverlap * 0.32;

                float shadowStrength = mix(0.6, 2.6, uShadow);
                float directLight = exp(-occlusion * shadowStrength) * clamp(0.62 + slope * 0.55, 0.12, 1.15);
                float powder = 1.0 - exp(-combinedHeight * 3.8);

                vec3 col = mix(uShadowColor, uMidColor, smoothstep(0.0, 0.58, combinedHeight * 0.65 + directLight * 0.45));
                col = mix(col, uLitColor, smoothstep(0.35, 0.95, directLight * (0.55 + 0.45 * powder)));

                float edgeRim = smoothstep(0.05, 0.45, combinedHeight) * (1.0 - smoothstep(0.45, 0.88, combinedHeight));
                col += uRimColor * edgeRim * directLight * 0.28;

                float alpha = smoothstep(0.01, 0.42, combinedHeight) * clamp(combinedHeight * 1.35, 0.0, 1.0);
                alpha = alpha * (1.18 - 0.18 * alpha) * vFade;

                gl_FragColor = vec4(col, alpha);
            }
        `;

        const uniforms = {
            uResolution: { value: new THREE.Vector2(width, height) },
            uTime: { value: 0 },
            uFlowTime: { value: 0 },
            uClosing: { value: state.closing },
            uTurbulence: { value: state.turbulence },
            uDensity: { value: state.density },
            uFluffiness: { value: state.fluffiness },
            uScale: { value: state.scale },
            uShadow: { value: state.shadow },
            uLitColor: { value: new THREE.Vector3(...state.colors.litColor) },
            uMidColor: { value: new THREE.Vector3(...state.colors.midColor) },
            uShadowColor: { value: new THREE.Vector3(...state.colors.shadowColor) },
            uRimColor: { value: new THREE.Vector3(...state.colors.rimColor) }
        };

        const material = new THREE.ShaderMaterial({
            vertexShader,
            fragmentShader,
            uniforms,
            transparent: true,
            depthWrite: false,
            depthTest: false
        });

        scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));

        let isVisible = false;
        let rafId = null;
        let lastRenderMs = 0;
        const startTimeMs = performance.now();
        let lastTime = startTimeMs;
        let needsOneStaticFrame = true;
        let slowFrameStreak = 0;
        let resizeTimer = null;

        function wakeCloudLoop() {
            if (contextLost || !isVisible || document.hidden) return;
            if (!rafId) {
                lastTime = performance.now();
                rafId = requestAnimationFrame(animate);
            }
        }

        function onResize() {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                width = window.innerWidth;
                height = window.innerHeight;
                applyRenderBufferSize();
                uniforms.uResolution.value.set(width, height);
                Object.assign(state, getResponsiveCloudConfig(width));
                uniforms.uDensity.value = state.density;
                uniforms.uTurbulence.value = state.turbulence;
                uniforms.uFluffiness.value = state.fluffiness;
                uniforms.uScale.value = state.scale;
                uniforms.uShadow.value = state.shadow;
                needsOneStaticFrame = true;
                updateScrollConvergence();
            }, 120);
        }
        window.addEventListener('resize', onResize, { passive: true });

        // Scroll Convergence: Smoothly closes in from Miracles UV Express through to Modern Transit Operators
        function updateScrollConvergence() {
            if (!caseSection) return;

            const vh = window.innerHeight;
            const caseRect = caseSection.getBoundingClientRect();
            const clientsRect = clientsSection ? clientsSection.getBoundingClientRect() : null;

            // Active zone: from case study entry through clients into the top of maps-zoom
            const inZone = caseRect.top <= vh + 100 && (clientsRect ? clientsRect.bottom >= -vh * 0.22 : caseRect.bottom >= -100);
            isVisible = inZone;

            if (inZone) {
                // Smooth slow convergence spanning across Miracles UV Express AND Trusted Transit Operators
                const startY = caseSection.offsetTop - vh * 0.85;
                const endY = clientsSection
                    ? clientsSection.offsetTop + (clientsSection.offsetHeight * 0.5)
                    : caseSection.offsetTop + caseSection.offsetHeight;
                const scrollSpan = Math.max(1, endY - startY);

                const progress = Math.max(0, Math.min(1, (window.scrollY - startY) / scrollSpan));
                // Gentle smooth ease
                const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;
                state.targetClosing = eased * state.maxClosing;

                // Subtle container fade parting cleanly into the zoom-out maps stage
                if (container) {
                    let rawAlpha = 1;
                    const exitTrigger = width <= 1024 ? vh * 0.35 : vh * 0.55;
                    const exitFloor = width <= 1024 ? -vh * 0.12 : -vh * 0.22;
                    if (clientsRect && clientsRect.bottom < exitTrigger) {
                        const exitSpan = Math.max(1, exitTrigger - exitFloor);
                        rawAlpha = Math.max(0, Math.min(1, (clientsRect.bottom - exitFloor) / exitSpan));
                    } else if (caseRect.top > vh * 0.7) {
                        rawAlpha = Math.max(0, Math.min(1, (vh - caseRect.top) / (vh * 0.3)));
                    }
                    container.style.opacity = String(rawAlpha * state.maxContainerAlpha);
                }

                needsOneStaticFrame = true;
                wakeCloudLoop();
            } else {
                if (container) container.style.opacity = '0';
                if (caseRect.top > vh) {
                    state.targetClosing = 0.0;
                } else if (clientsRect && clientsRect.bottom < 0) {
                    state.targetClosing = state.maxClosing;
                }
            }
        }
        window.addEventListener('scroll', updateScrollConvergence, { passive: true });
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && isVisible) {
                needsOneStaticFrame = true;
                wakeCloudLoop();
            }
        });
        updateScrollConvergence();

        function animate(now) {
            rafId = null;
            if (contextLost || !isVisible || document.hidden) return; // True 0% CPU & GPU when out of view!

            const isConverging = Math.abs(state.targetClosing - state.closing) > 0.0015;
            if (prefersReduced && !isConverging && !needsOneStaticFrame) {
                return;
            }

            const targetFps = isConverging ? perf.activeFps : perf.idleFps;
            const minFrameMs = 1000 / Math.max(1, targetFps);
            const elapsedSinceRender = now - lastRenderMs;

            if (elapsedSinceRender >= minFrameMs || needsOneStaticFrame) {
                const dt = Math.min((now - lastTime) * 0.001, 0.1);
                lastTime = now;

                if (!prefersReduced) {
                    uniforms.uTime.value = (now - startTimeMs) * 0.001;
                }
                uniforms.uFlowTime.value += dt * state.speed;

                // Frame-rate independent smooth convergence lerp
                const lerpFactor = prefersReduced ? 1.0 : Math.min(1.0, 1.0 - Math.pow(0.90, dt * 60));
                state.closing += (state.targetClosing - state.closing) * lerpFactor;
                uniforms.uClosing.value = state.closing;

                const t0 = performance.now();
                renderer.render(scene, camera);
                const renderDurationMs = performance.now() - t0;

                lastRenderMs = now;
                needsOneStaticFrame = false;

                // Dynamic adaptive resolution safety net for slow/low-end GPUs
                if (isConverging && (renderDurationMs > 24 || (elapsedSinceRender > 46 && elapsedSinceRender < 500))) {
                    slowFrameStreak++;
                    if (slowFrameStreak >= 10 && currentRenderScale > perf.minScale) {
                        currentRenderScale = Math.max(perf.minScale, currentRenderScale * 0.78);
                        perf.activeFps = Math.min(perf.activeFps, 24);
                        applyRenderBufferSize();
                        slowFrameStreak = 0;
                    }
                } else {
                    slowFrameStreak = Math.max(0, slowFrameStreak - 1);
                }
            }

            if (!prefersReduced || isConverging) {
                rafId = requestAnimationFrame(animate);
            }
        }

        if (isVisible) wakeCloudLoop();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

// 6. Preloader Dismiss Logic
window.dismissPreloader = function() {
    const preloader = document.getElementById('btPreloader');
    if (preloader) {
        preloader.classList.add('is-hidden');
    }
};

(function runPreloaderProgress() {
    const bar = document.getElementById('btPreloaderBar');
    const count = document.getElementById('btPreloaderCount');
    let pct = 0;
    const interval = setInterval(() => {
        pct += 12;
        if (pct > 100) pct = 100;
        if (bar) bar.style.width = pct + '%';
        if (count) count.textContent = pct + '%';

        if (pct >= 100) {
            clearInterval(interval);
            setTimeout(dismissPreloader, 180);
        }
    }, 60);

    // Fast fallback
    setTimeout(() => {
        clearInterval(interval);
        dismissPreloader();
    }, 1200);
})();

// 7. Download button handler for coming-soon native apps
document.querySelectorAll('[data-download]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        alert('BusTracker native mobile app is in final certification. You can launch and use the full live web application right now by tapping "Launch Live Passenger Map".');
    });
});

// 9. Operations Login Modal & Firebase Auth Integration
const firebaseConfig = {
    apiKey: "AIzaSyCydvGjdz6CajAzzuwAbCK6zh6n5OgSGE0",
    authDomain: "bustracker-ade78.firebaseapp.com",
    projectId: "bustracker-ade78",
    storageBucket: "bustracker-ade78.firebasestorage.app",
    messagingSenderId: "36188089619",
    appId: "1:36188089619:web:8bdfe334927f2612883ee6",
};

let auth = null;
if (typeof firebase !== 'undefined' && firebaseConfig.apiKey) {
    if (!firebase.apps.length) {
        firebase.initializeApp(firebaseConfig);
    }
    auth = firebase.auth();
}

const loginModal = document.getElementById('loginModal');
const openLoginButtons = document.querySelectorAll('[data-open-login]');
const closeLoginButtons = document.querySelectorAll('[data-close-login]');
const loginMessageEl = document.getElementById('modalLoginMessage');

function openLogin() {
    if (!loginModal) return;
    if (loginMessageEl) loginMessageEl.textContent = '';
    loginModal.classList.add('is-open');
    loginModal.setAttribute('aria-hidden', 'false');
    const emailInput = document.getElementById('modalEmail');
    if (emailInput) emailInput.focus();
}

function closeLogin() {
    if (!loginModal) return;
    loginModal.classList.remove('is-open');
    loginModal.setAttribute('aria-hidden', 'true');
}

openLoginButtons.forEach((b) => b.addEventListener('click', openLogin));
closeLoginButtons.forEach((b) => b.addEventListener('click', closeLogin));

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && loginModal && loginModal.classList.contains('is-open')) {
        closeLogin();
    }
});

const modalLoginForm = document.getElementById('modalLoginForm');
if (modalLoginForm) {
    modalLoginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const emailInput = document.getElementById('modalEmail');
        const passInput = document.getElementById('modalPassword');
        const submitBtn = modalLoginForm.querySelector('.login-submit');

        const email = emailInput ? emailInput.value.trim() : '';
        const password = passInput ? passInput.value : '';

        if (!email || !password) {
            if (loginMessageEl) loginMessageEl.textContent = 'Please enter both email and password.';
            return;
        }

        if (!auth) {
            if (loginMessageEl) loginMessageEl.textContent = 'Firebase Auth connecting... please try again in a moment.';
            return;
        }

        const origHtml = submitBtn.innerHTML;
        submitBtn.disabled = true;
        submitBtn.textContent = 'Authenticating...';
        if (loginMessageEl) loginMessageEl.textContent = '';

        try {
            const userCredential = await auth.signInWithEmailAndPassword(email, password);
            sessionStorage.setItem('bt_auth_active', 'true');
            sessionStorage.setItem('bt_auth_email', (userCredential?.user?.email) || email);
            window.location.href = '/dashboard';
        } catch (err) {
            if (loginMessageEl) {
                loginMessageEl.textContent = err.message || 'Invalid email or password.';
            }
            submitBtn.disabled = false;
            submitBtn.innerHTML = origHtml;
        }
    });
}

// 10. Client Availing & Live Carrier Logo Preview
(function setupClientAvailing() {
    const form = document.getElementById('availForm');
    if (!form) return;

    const companyInput = document.getElementById('availCompany');
    const routeFromInput = document.getElementById('availRouteFrom');
    const routeToInput = document.getElementById('availRouteTo');
    const routeInput = document.getElementById('availRoute');
    const workStartInput = document.getElementById('availWorkStart');
    const workEndInput = document.getElementById('availWorkEnd');
    const hoursStatusBadge = document.getElementById('availHoursStatus');
    const fleetInput = document.getElementById('availFleetCount');
    const contactInput = document.getElementById('availContact');
    const minusBtn = document.getElementById('availFleetMinus');
    const plusBtn = document.getElementById('availFleetPlus');
    const logoInput = document.getElementById('availLogoInput');
    const dropZone = document.getElementById('availUploadDrop');
    const filenameLabel = document.getElementById('availUploadFilename');
    const messageEl = document.getElementById('availMessage');

    const previewName = document.getElementById('availPreviewName');
    const previewRoute = document.getElementById('availPreviewRoute');
    const previewFleet = document.getElementById('availPreviewFleet');
    const previewHours = document.getElementById('availPreviewHours');
    const logoImg = document.getElementById('availLogoImg');
    const logoPlaceholder = document.getElementById('availLogoPlaceholder');
    const clearLogoBtn = document.getElementById('availClearLogo');

    let uploadedLogoDataUrl = '';
    let uploadedLogoName = '';

    function clampFleet(val) {
        const parsed = parseInt(val, 10);
        if (Number.isNaN(parsed) || parsed < 1) return 1;
        if (parsed > 999) return 999;
        return parsed;
    }

    function parseTimeMin(str, fallback) {
        const parts = String(str || fallback).split(':');
        if (parts.length < 2) return 0;
        return (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0);
    }

    function checkWithinWorkingHours(startStr, endStr) {
        const now = new Date();
        const cur = now.getHours() * 60 + now.getMinutes();
        const s = parseTimeMin(startStr, '05:00');
        const e = parseTimeMin(endStr, '21:00');
        return s <= e ? (cur >= s && cur <= e) : (cur >= s || cur <= e);
    }

    function computeCombinedRoute() {
        const fromVal = (routeFromInput?.value || '').trim();
        const toVal = (routeToInput?.value || '').trim();
        let combined = '';
        if (fromVal && toVal) {
            combined = `${fromVal} ⇄ ${toVal}`;
        } else if (fromVal) {
            combined = fromVal;
        } else if (toVal) {
            combined = toVal;
        }
        if (routeInput) routeInput.value = combined;
        return combined;
    }

    function syncPreview() {
        const name = (companyInput?.value || '').trim();
        const route = computeCombinedRoute();
        const units = clampFleet(fleetInput?.value || '4');
        const workStart = workStartInput?.value || '05:00';
        const workEnd = workEndInput?.value || '21:00';
        const isLiveNow = checkWithinWorkingHours(workStart, workEnd);

        if (previewName) previewName.textContent = name || 'Your Transit Line';
        if (previewRoute) previewRoute.textContent = route || 'From ⇄ To';
        if (previewFleet) previewFleet.textContent = `${units} ${units === 1 ? 'Active Unit' : 'Active Units'}`;
        if (previewHours) previewHours.textContent = `${workStart} – ${workEnd} (${isLiveNow ? 'Live' : 'Cut Off'})`;

        if (hoursStatusBadge) {
            hoursStatusBadge.textContent = isLiveNow ? 'Live Active' : 'Cut Off · Off-Hours';
            hoursStatusBadge.classList.toggle('is-active', isLiveNow);
            hoursStatusBadge.classList.toggle('is-cutoff', !isLiveNow);
        }
    }

    function clearMessage() {
        if (messageEl) {
            messageEl.textContent = '';
            messageEl.style.color = '';
        }
    }

    function clearLogoPreview() {
        uploadedLogoDataUrl = '';
        uploadedLogoName = '';
        if (logoInput) logoInput.value = '';
        if (logoImg) {
            logoImg.removeAttribute('src');
            logoImg.hidden = true;
        }
        if (logoPlaceholder) logoPlaceholder.hidden = false;
        if (clearLogoBtn) clearLogoBtn.hidden = true;
        if (filenameLabel) filenameLabel.textContent = 'Drop emblem or choose file';
        if (window.btAvailMap) window.btAvailMap.setEmblem('');
    }

    function loadLogoFile(file) {
        if (!file) return;
        clearMessage();
        const allowedImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
        if (!file.type || !allowedImageTypes.has(file.type)) {
            if (messageEl) {
                messageEl.textContent = 'Please upload a valid raster image file (PNG, JPG, WebP, or GIF).';
                messageEl.style.color = 'var(--route-red)';
            }
            return;
        }
        if (file.size > 4 * 1024 * 1024) {
            if (messageEl) {
                messageEl.textContent = 'Logo image exceeds 4 MB limit.';
                messageEl.style.color = 'var(--route-red)';
            }
            return;
        }

        const reader = new FileReader();
        reader.onload = (evt) => {
            const candidateDataUrl = String(evt.target?.result || '');
            if (!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(candidateDataUrl)) {
                if (messageEl) {
                    messageEl.textContent = 'Invalid raster image encoding.';
                    messageEl.style.color = 'var(--route-red)';
                }
                return;
            }
            uploadedLogoDataUrl = candidateDataUrl;
            uploadedLogoName = file.name;
            if (logoImg && uploadedLogoDataUrl) {
                logoImg.src = uploadedLogoDataUrl;
                logoImg.hidden = false;
            }
            if (logoPlaceholder) logoPlaceholder.hidden = true;
            if (clearLogoBtn) clearLogoBtn.hidden = false;
            if (filenameLabel) filenameLabel.textContent = file.name;
            if (window.btAvailMap) {
                window.btAvailMap.setEmblem(uploadedLogoDataUrl, (routeInput?.value || '').trim());
            }
        };
        reader.readAsDataURL(file);
    }

    [companyInput, routeFromInput, routeToInput, contactInput].forEach((input) => {
        if (!input) return;
        input.addEventListener('input', () => {
            clearMessage();
            syncPreview();
            if ((input === routeFromInput || input === routeToInput) && window.btAvailMap) {
                window.btAvailMap.scheduleRoute(computeCombinedRoute());
            }
        });
    });

    [routeFromInput, routeToInput].forEach((input) => {
        if (!input) return;
        input.addEventListener('blur', () => {
            if (window.btAvailMap) window.btAvailMap.applyRouteNow(computeCombinedRoute());
        });
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && window.btAvailMap) {
                e.preventDefault();
                window.btAvailMap.applyRouteNow(computeCombinedRoute());
            }
        });
    });

    [workStartInput, workEndInput].forEach((input) => {
        if (!input) return;
        input.addEventListener('input', () => {
            clearMessage();
            syncPreview();
            if (window.btAvailMap && window.btAvailMap.setWorkingHours) {
                window.btAvailMap.setWorkingHours(workStartInput?.value || '05:00', workEndInput?.value || '21:00');
            }
        });
        input.addEventListener('change', () => {
            syncPreview();
            if (window.btAvailMap && window.btAvailMap.setWorkingHours) {
                window.btAvailMap.setWorkingHours(workStartInput?.value || '05:00', workEndInput?.value || '21:00');
            }
        });
    });

    if (fleetInput) {
        fleetInput.addEventListener('input', () => {
            clearMessage();
            syncPreview();
            if (window.btAvailMap) window.btAvailMap.setFleetCount(clampFleet(fleetInput.value));
        });
        fleetInput.addEventListener('blur', () => {
            fleetInput.value = String(clampFleet(fleetInput.value));
            syncPreview();
            if (window.btAvailMap) window.btAvailMap.setFleetCount(clampFleet(fleetInput.value));
        });
    }

    if (minusBtn && fleetInput) {
        minusBtn.addEventListener('click', () => {
            fleetInput.value = String(clampFleet((parseInt(fleetInput.value, 10) || 1) - 1));
            clearMessage();
            syncPreview();
            if (window.btAvailMap) window.btAvailMap.setFleetCount(clampFleet(fleetInput.value));
        });
    }

    if (plusBtn && fleetInput) {
        plusBtn.addEventListener('click', () => {
            fleetInput.value = String(clampFleet((parseInt(fleetInput.value, 10) || 1) + 1));
            clearMessage();
            syncPreview();
            if (window.btAvailMap) window.btAvailMap.setFleetCount(clampFleet(fleetInput.value));
        });
    }

    if (logoInput) {
        logoInput.addEventListener('change', (e) => {
            const file = e.target.files && e.target.files[0];
            if (file) loadLogoFile(file);
        });
    }

    if (clearLogoBtn) {
        clearLogoBtn.addEventListener('click', clearLogoPreview);
    }

    if (dropZone) {
        ['dragenter', 'dragover'].forEach((evtName) => {
            dropZone.addEventListener(evtName, (e) => {
                e.preventDefault();
                dropZone.classList.add('is-dragover');
            });
        });
        ['dragleave', 'drop'].forEach((evtName) => {
            dropZone.addEventListener(evtName, (e) => {
                e.preventDefault();
                dropZone.classList.remove('is-dragover');
            });
        });
        dropZone.addEventListener('drop', (e) => {
            const file = e.dataTransfer?.files?.[0];
            if (file) loadLogoFile(file);
        });
    }

    form.addEventListener('submit', (e) => {
        e.preventDefault();
        const company = (companyInput?.value || '').trim();
        const routeFrom = (routeFromInput?.value || '').trim();
        const routeTo = (routeToInput?.value || '').trim();
        const route = computeCombinedRoute();
        const workStart = workStartInput?.value || '05:00';
        const workEnd = workEndInput?.value || '21:00';
        const contact = (contactInput?.value || '').trim();
        const fleetCount = clampFleet(fleetInput?.value || '4');

        if (!company) {
            if (messageEl) {
                messageEl.textContent = 'Enter your transit company or cooperative name.';
                messageEl.style.color = 'var(--route-red)';
            }
            companyInput?.focus();
            return;
        }
        if (!routeFrom) {
            if (messageEl) {
                messageEl.textContent = 'Specify the origin terminal (From) for your operating route.';
                messageEl.style.color = 'var(--route-red)';
            }
            routeFromInput?.focus();
            return;
        }
        if (!routeTo) {
            if (messageEl) {
                messageEl.textContent = 'Specify the destination terminal (To) for your operating route.';
                messageEl.style.color = 'var(--route-red)';
            }
            routeToInput?.focus();
            return;
        }
        if (!contact || !contact.includes('@')) {
            if (messageEl) {
                messageEl.textContent = 'Provide a valid operator email so our team can coordinate.';
                messageEl.style.color = 'var(--route-red)';
            }
            contactInput?.focus();
            return;
        }

        const reqId = `req_${Date.now()}`;
        const record = {
            id: reqId,
            company,
            routeFrom,
            routeTo,
            route,
            workStart,
            workEnd,
            fleetCount,
            contact,
            logoName: uploadedLogoName || null,
            hasLogo: Boolean(uploadedLogoDataUrl),
            status: 'pending',
            timestamp: new Date().toISOString(),
        };

        const fullRecord = {
            ...record,
            logoDataUrl: uploadedLogoDataUrl && uploadedLogoDataUrl.length < 180000 ? uploadedLogoDataUrl : null,
        };

        try {
            const existing = JSON.parse(localStorage.getItem('busTrackerClientInquiries') || '[]');
            existing.unshift(fullRecord);
            localStorage.setItem('busTrackerClientInquiries', JSON.stringify(existing));
        } catch (err) {
            try {
                const fallback = JSON.parse(localStorage.getItem('busTrackerClientInquiries') || '[]');
                fallback.unshift(record);
                localStorage.setItem('busTrackerClientInquiries', JSON.stringify(fallback));
            } catch (err2) {}
        }

        // Sync onboarding request to Firebase RTDB /clientRequests so Owner can Accept or Decline in Dashboard
        fetch(`https://bustracker-ade78-default-rtdb.asia-southeast1.firebasedatabase.app/clientRequests/${encodeURIComponent(reqId)}.json`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fullRecord),
        }).catch(() => {});

        if (messageEl) {
            messageEl.textContent = `Request sent for ${company} (${fleetCount} ${fleetCount === 1 ? 'bus' : 'buses'} · ${routeFrom} → ${routeTo} · Hours ${workStart}–${workEnd}) — pending approval in Dashboard.`;
            messageEl.style.color = 'var(--dusk-deep)';
        }

        if (window.btAvailMap) {
            window.btAvailMap.setFleetCount(fleetCount);
            if (window.btAvailMap.setWorkingHours) window.btAvailMap.setWorkingHours(workStart, workEnd);
            window.btAvailMap.applyRouteNow(route);
        }

        if (window.innerWidth < 1024) {
            const availSec = document.getElementById('avail-tracker');
            if (availSec) availSec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    });

    syncPreview();
})();

// 11. Live OpenFreeMap + MapLibre GL Stage Behind Avail BusTracker (Zero Miracles Data)
(function setupAvailLiveMap() {
    const mapContainer = document.getElementById('availMapStage');
    const mapFeather = document.getElementById('availMapFeather');
    const driverApkBand = document.getElementById('driver-apk');
    const availSection = document.getElementById('avail-tracker');
    const clientsSection = document.getElementById('clients');
    const locateBtn = document.getElementById('availLocateBtn');
    const routeSyncEl = document.getElementById('availRouteSync');
    if (!mapContainer || (!driverApkBand && !availSection)) return;

    const FALLBACK_CENTER = [121.0244, 14.5547];
    const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
    const geocodeCache = new Map();

    let map = null;
    let mapInitialized = false;
    let mapLoaded = false;
    let userCoords = null;
    let hereMarker = null;
    let endpointMarkers = [];
    let fleetMarkers = [];
    let routeCoords = null;
    let routeCumDist = null;
    let routeTotalDist = 0;
    let currentEmblemUrl = '';
    let currentFleetCount = Math.max(1, Math.min(999, parseInt(document.getElementById('availFleetCount')?.value || '4', 10) || 4));
    let activeRouteQuery = '';
    let hasActiveRoute = false;
    let isLoopRoute = false;
    let userManuallyPanned = false;
    let scrollRAF = null;
    let fleetRAF = null;
    let lastFleetTickMs = 0;
    let routeDebounceTimer = null;
    let lastRequestedRouteKey = '';

    function getMapPadding() {
        if (window.innerWidth >= 1024) {
            return { top: 84, bottom: 72, left: 445, right: 64 };
        }
        const mobileBottomPad = Math.round(Math.min(window.innerHeight * 0.54, 460));
        return { top: 72, bottom: mobileBottomPad, left: 20, right: 20 };
    }

    function setSyncStatus(text) {
        if (routeSyncEl) routeSyncEl.textContent = text || '';
    }

    function placeHereMarker(coords) {
        if (!map || typeof maplibregl === 'undefined') return;
        userCoords = coords;

        if (!hereMarker) {
            const el = document.createElement('div');
            el.className = 'bt-here-marker';
            const dotWrap = document.createElement('div');
            dotWrap.className = 'bt-here-dot-wrap';
            const ring = document.createElement('div');
            ring.className = 'bt-here-ring';
            const core = document.createElement('div');
            core.className = 'bt-here-core';
            dotWrap.append(ring, core);
            el.append(dotWrap);
            hereMarker = new maplibregl.Marker({ element: el, anchor: 'center' })
                .setLngLat(coords)
                .addTo(map);
        } else {
            hereMarker.setLngLat(coords);
        }
    }

    let userGeoWatchId = null;
    let userGeoSettleTimer = null;
    let isFlyingToUser = false;

    function getScrollCameraPose() {
        const vh = window.innerHeight || 800;
        const isDesktop = window.innerWidth >= 1024;
        const startY = isDesktop
            ? ((driverApkBand ? driverApkBand.offsetTop : availSection.offsetTop) - vh * 0.78)
            : (availSection.offsetTop - vh * 0.78);
        const maxY = Math.max(startY + vh * 0.85, document.documentElement.scrollHeight - vh);
        const raw = Math.max(0, Math.min(1, (window.scrollY - startY) / Math.max(1, maxY - startY)));
        const eased = raw < 0.5 ? 2 * raw * raw : 1 - Math.pow(-2 * raw + 2, 2) / 2;
        const startZoom = isDesktop ? 15.2 : 14.3;
        return {
            zoom: startZoom - eased * 3.2,
            pitch: eased * 42,
        };
    }

    function stopHomeGeoWatch() {
        if (userGeoWatchId != null && 'geolocation' in navigator) {
            navigator.geolocation.clearWatch(userGeoWatchId);
        }
        userGeoWatchId = null;
        if (userGeoSettleTimer) {
            clearTimeout(userGeoSettleTimer);
            userGeoSettleTimer = null;
        }
    }

    function locateUser(forceFly = false) {
        if (!map) return;

        if (!('geolocation' in navigator)) {
            placeHereMarker(FALLBACK_CENTER);
            if (forceFly && !hasActiveRoute) {
                const pose = getScrollCameraPose();
                map.flyTo({ center: FALLBACK_CENTER, zoom: pose.zoom, pitch: pose.pitch, padding: getMapPadding(), duration: 1000 });
            }
            return;
        }

        stopHomeGeoWatch();
        let bestFix = null;
        let settled = false;
        let triedLowAccuracyFallback = false;

        const commitFix = (pos) => {
            const coords = [pos.coords.longitude, pos.coords.latitude];
            userManuallyPanned = false;
            placeHereMarker(coords);
            if ((forceFly || !hasActiveRoute) && map) {
                const pose = getScrollCameraPose();
                isFlyingToUser = true;
                map.once('moveend', () => {
                    isFlyingToUser = false;
                });
                map.flyTo({
                    center: coords,
                    zoom: pose.zoom,
                    pitch: pose.pitch,
                    padding: getMapPadding(),
                    duration: 950,
                });
            }
        };

        const runLowAccuracyFallback = () => {
            if (settled || bestFix || triedLowAccuracyFallback) return;
            triedLowAccuracyFallback = true;
            navigator.geolocation.getCurrentPosition(
                (pos) => {
                    if (!settled && !bestFix) {
                        bestFix = pos;
                        commitFix(pos);
                        settled = true;
                    }
                },
                () => {
                    if (!userCoords) placeHereMarker(FALLBACK_CENTER);
                    settled = true;
                },
                { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
            );
        };

        const finishWatch = (allowFallback = true) => {
            if (settled) return;
            stopHomeGeoWatch();
            if (bestFix) {
                settled = true;
                commitFix(bestFix);
            } else if (allowFallback) {
                runLowAccuracyFallback();
            } else {
                settled = true;
                if (!userCoords) placeHereMarker(FALLBACK_CENTER);
                if (forceFly && !hasActiveRoute && map) {
                    const pose = getScrollCameraPose();
                    map.flyTo({
                        center: userCoords || FALLBACK_CENTER,
                        zoom: pose.zoom,
                        pitch: pose.pitch,
                        padding: getMapPadding(),
                        duration: 950,
                    });
                }
            }
        };

        userGeoSettleTimer = setTimeout(() => finishWatch(true), 4500);

        userGeoWatchId = navigator.geolocation.watchPosition(
            (pos) => {
                const acc = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : 9999;
                if (!bestFix || acc < bestFix.coords.accuracy) {
                    bestFix = pos;
                    commitFix(pos);
                }
                if (acc <= 40) {
                    settled = true;
                    stopHomeGeoWatch();
                }
            },
            (err) => {
                finishWatch(Boolean(!err || err.code !== 1));
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
        );
    }

    function createEmblemMarkerNode(emblemUrl) {
        const wrap = document.createElement('div');
        wrap.className = 'bt-emblem-bus';

        const arrow = document.createElement('span');
        arrow.className = 'bt-emblem-heading';
        wrap.appendChild(arrow);

        if (emblemUrl) {
            const img = document.createElement('img');
            img.src = emblemUrl;
            img.alt = 'Client emblem unit';
            wrap.appendChild(img);
        } else {
            const mono = document.createElement('span');
            mono.className = 'bt-emblem-fallback';
            mono.textContent = 'BT';
            wrap.appendChild(mono);
        }
        return wrap;
    }

    function refreshAllEmblemIcons() {
        fleetMarkers.forEach((item) => {
            const el = item.marker.getElement();
            const existingImg = el.querySelector('img');
            const existingFallback = el.querySelector('.bt-emblem-fallback');
            if (currentEmblemUrl) {
                if (existingFallback) existingFallback.remove();
                if (existingImg) {
                    existingImg.src = currentEmblemUrl;
                } else {
                    const img = document.createElement('img');
                    img.src = currentEmblemUrl;
                    img.alt = 'Client emblem unit';
                    el.appendChild(img);
                }
            } else {
                if (existingImg) existingImg.remove();
                if (!existingFallback) {
                    const mono = document.createElement('span');
                    mono.className = 'bt-emblem-fallback';
                    mono.textContent = 'BT';
                    el.appendChild(mono);
                }
            }
        });
    }

    function clearClientRouteOnMap() {
        hasActiveRoute = false;
        isLoopRoute = false;
        routeCoords = null;
        routeCumDist = null;
        routeTotalDist = 0;

        if (fleetRAF) {
            cancelAnimationFrame(fleetRAF);
            fleetRAF = null;
        }
        lastFleetTickMs = 0;
        fleetMarkers.forEach((m) => m.marker.remove());
        fleetMarkers = [];
        endpointMarkers.forEach((m) => m.remove());
        endpointMarkers = [];

        if (map && mapLoaded) {
            const emptyGeo = { type: 'FeatureCollection', features: [] };
            const src = map.getSource('client-corridor-source');
            if (src) src.setData(emptyGeo);
        }
    }

    function sampleCorridorPoint(targetDist) {
        if (!routeCoords || !routeCumDist || routeCumDist.length < 2) {
            return routeCoords ? routeCoords[0] : FALLBACK_CENTER;
        }
        const clamped = Math.max(0, Math.min(routeTotalDist, targetDist));
        let lo = 0;
        let hi = routeCumDist.length - 1;
        while (lo + 1 < hi) {
            const mid = (lo + hi) >> 1;
            if (routeCumDist[mid] <= clamped) lo = mid;
            else hi = mid;
        }
        const d0 = routeCumDist[lo];
        const d1 = routeCumDist[lo + 1] ?? d0;
        const frac = d1 > d0 ? (clamped - d0) / (d1 - d0) : 0;
        const pA = routeCoords[lo];
        const pB = routeCoords[Math.min(routeCoords.length - 1, lo + 1)];
        return [pA[0] + (pB[0] - pA[0]) * frac, pA[1] + (pB[1] - pA[1]) * frac];
    }

    function computeSmoothHeading(dist, dir) {
        if (!routeCoords || routeTotalDist <= 0) return 0;
        const span = Math.min(routeTotalDist * 0.25, Math.max(routeTotalDist * 0.018, 0.0005));
        const dBack = isLoopRoute
            ? (dist - span + routeTotalDist) % routeTotalDist
            : Math.max(0, dist - span);
        const dAhead = isLoopRoute
            ? (dist + span) % routeTotalDist
            : Math.min(routeTotalDist, dist + span);
        const pBack = sampleCorridorPoint(dBack);
        const pAhead = sampleCorridorPoint(dAhead);
        const midLatRad = ((pBack[1] + pAhead[1]) * 0.5) * (Math.PI / 180);
        const dLng = (pAhead[0] - pBack[0]) * Math.cos(midLatRad) * dir;
        const dLat = (pAhead[1] - pBack[1]) * dir;
        if (Math.hypot(dLng, dLat) < 1e-9) return 0;
        return (Math.atan2(dLng, dLat) * 180) / Math.PI;
    }

    function easeDepotCruise(legProgress) {
        const dwell = 0.045;
        if (legProgress <= dwell) return 0;
        if (legProgress >= 1 - dwell) return 1;
        const t = (legProgress - dwell) / (1 - 2 * dwell);
        const ramp = 0.14;
        const vCruise = 1 / (1 - ramp);
        if (t < ramp) {
            const s = t / ramp;
            return 0.5 * vCruise * ramp * s * s;
        }
        if (t > 1 - ramp) {
            const s = (1 - t) / ramp;
            return 1 - 0.5 * vCruise * ramp * s * s;
        }
        return 0.5 * vCruise * ramp + vCruise * (t - ramp);
    }

    function evalUnitKinematics(cycleVal) {
        if (isLoopRoute) {
            const u = ((cycleVal % 1) + 1) % 1;
            const dist = u * routeTotalDist;
            return { dist, dir: 1 };
        }
        const wrapped = ((cycleVal % 2) + 2) % 2;
        const forward = wrapped <= 1;
        const rawLeg = forward ? wrapped : 2 - wrapped;
        const u = easeDepotCruise(rawLeg);
        return { dist: u * routeTotalDist, dir: forward ? 1 : -1 };
    }

    let currentWorkStart = document.getElementById('availWorkStart')?.value || '05:00';
    let currentWorkEnd = document.getElementById('availWorkEnd')?.value || '21:00';

    function isAvailWithinWorkingHours() {
        const parseMin = (str, fb) => {
            const p = String(str || fb).split(':');
            return p.length >= 2 ? (Number(p[0]) || 0) * 60 + (Number(p[1]) || 0) : 0;
        };
        const now = new Date();
        const cur = now.getHours() * 60 + now.getMinutes();
        const s = parseMin(currentWorkStart, '05:00');
        const e = parseMin(currentWorkEnd, '21:00');
        return s <= e ? (cur >= s && cur <= e) : (cur >= s || cur <= e);
    }

    function buildFleetMarkersForRoute() {
        if (!map || !routeCoords || routeCoords.length < 2) return;
        fleetMarkers.forEach((m) => m.marker.remove());
        fleetMarkers = [];
        setSyncStatus('Mapped on live grid');

        const visibleUnits = Math.max(1, Math.min(6, currentFleetCount || 4));
        const period = isLoopRoute ? 1 : 2;
        const cruiseSpeed = isLoopRoute ? 0.0135 : 0.0165;

        for (let i = 0; i < visibleUnits; i++) {
            const phase = (i / visibleUnits) * period;
            const kin = evalUnitKinematics(phase);
            const startPos = sampleCorridorPoint(kin.dist);
            const initHeading = computeSmoothHeading(kin.dist, kin.dir);

            const el = createEmblemMarkerNode(currentEmblemUrl);
            const arrow = el.querySelector('.bt-emblem-heading');
            if (arrow) {
                arrow.style.transform = `rotate(${(initHeading - map.getBearing()).toFixed(1)}deg)`;
            }

            const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
                .setLngLat(startPos)
                .addTo(map);

            fleetMarkers.push({
                marker,
                cycle: phase,
                speed: cruiseSpeed,
                headingDeg: initHeading,
            });
        }

        lastFleetTickMs = 0;
        if (!fleetRAF) {
            const tickFleet = (nowMs) => {
                if (!hasActiveRoute || !routeCoords || !routeCumDist || routeTotalDist <= 0) {
                    fleetRAF = null;
                    lastFleetTickMs = 0;
                    return;
                }
                const dt = lastFleetTickMs > 0
                    ? Math.min(0.05, Math.max(0, (nowMs - lastFleetTickMs) * 0.001))
                    : 0.016;
                lastFleetTickMs = nowMs;

                const mapBearing = map ? map.getBearing() : 0;
                const loopPeriod = isLoopRoute ? 1 : 2;

                fleetMarkers.forEach((item) => {
                    item.cycle = (item.cycle + item.speed * dt) % loopPeriod;
                    const kin = evalUnitKinematics(item.cycle);
                    const pos = sampleCorridorPoint(kin.dist);
                    item.marker.setLngLat(pos);

                    const rawHeading = computeSmoothHeading(kin.dist, kin.dir);
                    const angleDiff = ((rawHeading - item.headingDeg + 540) % 360) - 180;
                    item.headingDeg += angleDiff * Math.min(1, dt * 5.5);

                    const arrow = item.marker.getElement().querySelector('.bt-emblem-heading');
                    if (arrow) {
                        arrow.style.transform = `rotate(${(item.headingDeg - mapBearing).toFixed(1)}deg)`;
                    }
                });
                fleetRAF = requestAnimationFrame(tickFleet);
            };
            fleetRAF = requestAnimationFrame(tickFleet);
        }
    }

    function ensureRouteLayers() {
        if (!map || !mapLoaded) return;
        if (!map.getSource('client-corridor-source')) {
            map.addSource('client-corridor-source', {
                type: 'geojson',
                data: { type: 'FeatureCollection', features: [] },
            });
            map.addLayer({
                id: 'client-corridor-halo',
                type: 'line',
                source: 'client-corridor-source',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': '#2355B2',
                    'line-width': 11,
                    'line-opacity': 0.22,
                },
            });
            map.addLayer({
                id: 'client-corridor-core',
                type: 'line',
                source: 'client-corridor-source',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': '#2355B2',
                    'line-width': 4,
                    'line-opacity': 0.92,
                },
            });
            map.addLayer({
                id: 'client-corridor-accent',
                type: 'line',
                source: 'client-corridor-source',
                layout: { 'line-cap': 'round', 'line-join': 'round' },
                paint: {
                    'line-color': '#C78E18',
                    'line-width': 2,
                    'line-dasharray': [2, 3],
                    'line-opacity': 0.9,
                },
            });
        }
    }

    async function geocodePlace(query) {
        const clean = query.trim();
        if (!clean) return null;
        if (geocodeCache.has(clean.toLowerCase())) {
            return geocodeCache.get(clean.toLowerCase());
        }

        const headers = { Accept: 'application/json' };
        // Prefer local country lookup first for fast Philippine town disambiguation, then global
        const attempts = [
            `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ph&accept-language=en&q=${encodeURIComponent(clean)}`,
            `https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=en&q=${encodeURIComponent(clean)}`,
        ];

        for (const url of attempts) {
            try {
                const res = await fetch(url, { headers });
                if (!res.ok) continue;
                const data = await res.json();
                if (Array.isArray(data) && data.length > 0) {
                    const hit = {
                        coords: [parseFloat(data[0].lon), parseFloat(data[0].lat)],
                        label: clean,
                    };
                    geocodeCache.set(clean.toLowerCase(), hit);
                    return hit;
                }
            } catch (err) {}
        }
        return null;
    }

    async function fetchRoadCorridor(origCoords, destCoords) {
        const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${origCoords[0]},${origCoords[1]};${destCoords[0]},${destCoords[1]}?overview=full&geometries=geojson`;
        try {
            const res = await fetch(osrmUrl);
            if (res.ok) {
                const json = await res.json();
                const coords = json?.routes?.[0]?.geometry?.coordinates;
                if (Array.isArray(coords) && coords.length >= 2) {
                    return coords;
                }
            }
        } catch (err) {}

        // Smooth curved fallback corridor if road API unavailable
        const fallback = [];
        const steps = 32;
        const midLng = (origCoords[0] + destCoords[0]) * 0.5;
        const midLat = (origCoords[1] + destCoords[1]) * 0.5;
        const dx = destCoords[0] - origCoords[0];
        const dy = destCoords[1] - origCoords[1];
        const ctrlLng = midLng - dy * 0.14;
        const ctrlLat = midLat + dx * 0.14;
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const omt = 1 - t;
            fallback.push([
                omt * omt * origCoords[0] + 2 * omt * t * ctrlLng + t * t * destCoords[0],
                omt * omt * origCoords[1] + 2 * omt * t * ctrlLat + t * t * destCoords[1],
            ]);
        }
        return fallback;
    }

    function parseCorridorEndpoints(routeText) {
        const cleaned = (routeText || '').trim();
        if (!cleaned) return [];
        const parts = cleaned.split(/\s*(?:⇄|↔|<->|->|—|–|\s+-\s+|\s+to\s+)\s*/i).map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 2) return [parts[0], parts[parts.length - 1]];
        return [cleaned];
    }

    async function routeCorridorOnMap(routeText) {
        activeRouteQuery = (routeText || '').trim();
        if (activeRouteQuery.length < 2) {
            clearClientRouteOnMap();
            setSyncStatus('');
            if (map && userCoords) {
                userManuallyPanned = false;
                map.flyTo({ center: userCoords, zoom: 12.6, pitch: 32, padding: getMapPadding(), duration: 1100 });
            }
            return;
        }

        const endpoints = parseCorridorEndpoints(activeRouteQuery);
        const requestKey = endpoints.join('|').toLowerCase();
        if (requestKey === lastRequestedRouteKey && hasActiveRoute) return;

        initMapOnce();
        setSyncStatus('Mapping corridor...');

        const origHit = await geocodePlace(endpoints[0]);
        if (!origHit) {
            setSyncStatus('Route not found');
            return;
        }

        let destHit = null;
        if (endpoints.length >= 2) {
            destHit = await geocodePlace(endpoints[1]);
        }

        // Wait briefly if MapLibre style still initializing
        if (!map || !mapLoaded) {
            setTimeout(() => routeCorridorOnMap(activeRouteQuery), 350);
            return;
        }

        ensureRouteLayers();
        endpointMarkers.forEach((m) => m.remove());
        endpointMarkers = [];

        let lineCoords;
        if (destHit) {
            lineCoords = await fetchRoadCorridor(origHit.coords, destHit.coords);
            [origHit, destHit].forEach((stop) => {
                const pin = document.createElement('div');
                pin.className = 'bt-stop-pin';
                const sq = document.createElement('span');
                sq.className = 'bt-stop-square';
                const tag = document.createElement('span');
                tag.className = 'bt-stop-tag';
                tag.textContent = String(stop.label || '');
                pin.append(sq, tag);
                endpointMarkers.push(new maplibregl.Marker({ element: pin, anchor: 'left' }).setLngLat(stop.coords).addTo(map));
            });
        } else {
            // Single terminal / town loop (~3km orbital corridor)
            const [cx, cy] = origHit.coords;
            const rLng = 0.022;
            const rLat = 0.018;
            lineCoords = [];
            for (let k = 0; k <= 36; k++) {
                const a = (k / 36) * Math.PI * 2;
                lineCoords.push([cx + Math.cos(a) * rLng, cy + Math.sin(a) * rLat]);
            }
            const pin = document.createElement('div');
            pin.className = 'bt-stop-pin';
            const sq = document.createElement('span');
            sq.className = 'bt-stop-square';
            const tag = document.createElement('span');
            tag.className = 'bt-stop-tag';
            tag.textContent = String(origHit.label || '');
            pin.append(sq, tag);
            endpointMarkers.push(new maplibregl.Marker({ element: pin, anchor: 'left' }).setLngLat(origHit.coords).addTo(map));
        }

        routeCoords = lineCoords;
        routeCumDist = [0];
        let total = 0;
        for (let i = 1; i < lineCoords.length; i++) {
            const dx = lineCoords[i][0] - lineCoords[i - 1][0];
            const dy = lineCoords[i][1] - lineCoords[i - 1][1];
            total += Math.hypot(dx, dy);
            routeCumDist.push(total);
        }
        routeTotalDist = total;
        isLoopRoute = !destHit;
        hasActiveRoute = true;
        lastRequestedRouteKey = requestKey;
        userManuallyPanned = false;

        const source = map.getSource('client-corridor-source');
        if (source) {
            source.setData({
                type: 'FeatureCollection',
                features: [{
                    type: 'Feature',
                    geometry: { type: 'LineString', coordinates: lineCoords },
                }],
            });
        }

        buildFleetMarkersForRoute();

        const bounds = lineCoords.reduce(
            (b, pt) => b.extend(pt),
            new maplibregl.LngLatBounds(lineCoords[0], lineCoords[0])
        );
        map.fitBounds(bounds, {
            padding: getMapPadding(),
            pitch: 42,
            maxZoom: 13.8,
            duration: 1500,
        });

        setSyncStatus('Mapped on live grid');
    }

    function syncMapInteractivity() {
        if (!map) return;
        map.scrollZoom.disable();
        map.dragPan.disable();
        map.dragRotate.disable();
        map.doubleClickZoom.disable();
        map.touchZoomRotate.disable();
        map.boxZoom.disable();
        map.keyboard.disable();
    }

    function initMapOnce() {
        if (mapInitialized || typeof maplibregl === 'undefined') return;
        mapInitialized = true;

        map = new maplibregl.Map({
            container: mapContainer,
            style: STYLE_URL,
            center: FALLBACK_CENTER,
            zoom: 15.2,
            pitch: 10,
            bearing: 0,
            interactive: false,
            attributionControl: false,
        });

        syncMapInteractivity();

        map.on('load', () => {
            mapLoaded = true;
            syncMapInteractivity();
            ensureRouteLayers();
            locateUser(false);
            if (activeRouteQuery.length >= 2) {
                routeCorridorOnMap(activeRouteQuery);
            }
        });
    }

    function updateMapVisibilityAndZoom() {
        scrollRAF = null;
        const vh = window.innerHeight;
        const isDesktop = window.innerWidth > 1024;
        const enterEl = isDesktop ? (driverApkBand || availSection) : availSection;
        const enterRect = enterEl.getBoundingClientRect();
        const apkRect = driverApkBand ? driverApkBand.getBoundingClientRect() : null;
        const fadeOutEl = isDesktop ? clientsSection : (driverApkBand || clientsSection);
        const fadeBottom = fadeOutEl ? fadeOutEl.getBoundingClientRect().bottom : enterRect.top;

        // On mobile/portrait, wait until user has finished scrolling through sticky #driver-apk
        // (once the 220vh/230vh band unpins and its bottom starts rising past 94% vh).
        const apkFinishedMobile = !isDesktop && apkRect ? apkRect.bottom <= vh * 0.94 : true;
        const isVisible = isDesktop ? (enterRect.top <= vh + 180) : (apkFinishedMobile && enterRect.top <= vh * 0.94);
        if (!isVisible) {
            mapContainer.style.opacity = '0';
            mapContainer.classList.remove('is-active');
            if (mapFeather) mapFeather.style.opacity = '0';
            if (locateBtn) locateBtn.classList.remove('is-visible');
            return;
        }

        if (!mapInitialized) initMapOnce();

        const fadeStart = isDesktop ? vh * 0.95 : vh * 0.92;
        const fadeEnd = isDesktop ? vh * 0.25 : vh * 0.30;
        const enterAlpha = Math.max(0, Math.min(1, (fadeStart - enterRect.top) / Math.max(1, fadeStart - fadeEnd)));
        const cloudHandover = isDesktop && fadeOutEl ? Math.max(0.25, Math.min(1, 1 - (fadeBottom / (vh * 0.8)))) : 1;
        const alpha = Math.min(1, enterAlpha * Math.max(enterAlpha, cloudHandover));

        mapContainer.style.opacity = String(alpha);
        if (mapFeather) mapFeather.style.opacity = String(alpha);

        mapContainer.classList.remove('is-active');
        if (locateBtn) locateBtn.classList.toggle('is-visible', alpha >= 0.45);

        // Smooth scroll-driven zoom-out around the user's blue pin until custom route is mapped
        if (map && mapLoaded && !hasActiveRoute && !isFlyingToUser) {
            const pose = getScrollCameraPose();
            const targetCenter = userCoords || FALLBACK_CENTER;
            const curCenter = map.getCenter();
            const centerDrifted = Math.abs(curCenter.lng - targetCenter[0]) > 0.0002 || Math.abs(curCenter.lat - targetCenter[1]) > 0.0002;
            if (centerDrifted || Math.abs(map.getZoom() - pose.zoom) > 0.02 || Math.abs(map.getPitch() - pose.pitch) > 0.5) {
                map.jumpTo({
                    center: targetCenter,
                    zoom: pose.zoom,
                    pitch: pose.pitch,
                    padding: getMapPadding(),
                });
            }
        }
    }

    window.addEventListener('scroll', () => {
        if (!scrollRAF) scrollRAF = requestAnimationFrame(updateMapVisibilityAndZoom);
    }, { passive: true });
    window.addEventListener('resize', syncMapInteractivity, { passive: true });
    updateMapVisibilityAndZoom();

    if (locateBtn) {
        locateBtn.addEventListener('click', () => {
            initMapOnce();
            clearClientRouteOnMap();
            lastRequestedRouteKey = '';
            setSyncStatus('');
            locateUser(true);
        });
    }

    window.btAvailMap = {
        setEmblem(dataUrl, routeText) {
            currentEmblemUrl = dataUrl || '';
            refreshAllEmblemIcons();
            if (currentEmblemUrl && routeText && routeText.trim().length >= 2) {
                routeCorridorOnMap(routeText);
            }
        },
        setFleetCount(count) {
            currentFleetCount = count;
            if (hasActiveRoute) buildFleetMarkersForRoute();
        },
        setWorkingHours(startStr, endStr) {
            currentWorkStart = startStr || '05:00';
            currentWorkEnd = endStr || '21:00';
            if (hasActiveRoute) buildFleetMarkersForRoute();
        },
        scheduleRoute(text) {
            clearTimeout(routeDebounceTimer);
            const clean = (text || '').trim();
            if (clean.length < 2) {
                routeCorridorOnMap('');
                return;
            }
            routeDebounceTimer = setTimeout(() => {
                routeCorridorOnMap(clean);
            }, 720);
        },
        applyRouteNow(text) {
            clearTimeout(routeDebounceTimer);
            routeCorridorOnMap(text);
        },
    };
})();
