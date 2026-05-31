class MusicPlayer {
    constructor() {
        this.audio = document.getElementById('audio-element');
        this.playlist = [];
        this.currentIndex = 0;
        this.isPlaying = false;
        this.playMode = 'list'; // list, single, random
        this.volume = 1;
        this.lyrics = [];
        this.musicLibrary = []; // 本地歌曲库
        this.currentPlaylistIndices = []; // 当前播放列表的歌曲索引
        this.playlists = {}; // 歌单 { name: { songs: [] } }

        this.DB_NAME = 'MusicPlayerDB';
        this.DB_VERSION = 11;
        this.STORES = ['musicFiles', 'playlists', 'currentPlaylist'];
        this.lyricsFolderHandle = null;

        this.initElements();
        this.bindEvents();
        this.loadConfig();
        this.initLyricsDisplay();

        // 等待所有数据加载完成后恢复播放状态
        this.loadMusicLibrary().then(() => {
            this.renderMusicLibrary();
            return this.loadPlaylists();
        }).then(() => {
            this.renderPlaylists();
            return this.loadCurrentPlaylist();
        }).then(() => {
            this.renderPlaylist();
            // 恢复播放状态
            this.restoreLastPlayback();
        }).catch(err => console.error('加载失败:', err));
    }

    // 恢复上次播放状态
    restoreLastPlayback() {
        // 恢复上次播放的歌曲索引
        const lastIndex = localStorage.getItem('lastPlayIndex');
        if (lastIndex !== null && this.playlist.length > 0) {
            const index = parseInt(lastIndex);
            if (index >= 0 && index < this.playlist.length) {
                this.currentIndex = index;
                const song = this.playlist[index];
                this.elements.songTitleDisplay.textContent = `${song.name} - ${song.artist || '未知艺术家'}`;
                this.audio.src = song.url;
                this.audio.load();
                this.updatePlaylistHighlight();
                // 加载歌词
                this.loadLyrics(song.name);
            }
        }

        // 恢复播放状态 - 如果上次在播放，尝试自动播放
        const wasPlaying = localStorage.getItem('wasPlaying') === 'true';
        if (wasPlaying && this.playlist.length > 0) {
            // 先静音再播放，绕过浏览器自动播放限制
            this.audio.muted = true;
            this.audio.play().then(() => {
                // 播放成功后取消静音
                setTimeout(() => {
                    this.audio.muted = false;
                    this.isPlaying = true;
                    this.elements.playBtn.textContent = '⏸';
                    this.updateAlbumArtAnimation();
                }, 100);
            }).catch(() => {
                // 播放失败，保持暂停状态
                this.isPlaying = false;
                this.elements.playBtn.textContent = '▶';
            });
        }
    }

    // 保存播放状态
    savePlaybackState() {
        localStorage.setItem('lastPlayIndex', this.currentIndex);
        localStorage.setItem('wasPlaying', this.isPlaying);
    }

    // 统一的数据库初始化，确保所有存储都存在
    initDB() {
        return new Promise((resolve, reject) => {
            let version = this.DB_VERSION;
            const tryOpen = () => {
                const request = indexedDB.open(this.DB_NAME, version);

                request.onerror = () => reject(request.error);

                request.onupgradeneeded = (event) => {
                    const db = event.target.result;
                    this.STORES.forEach(storeName => {
                        if (!db.objectStoreNames.contains(storeName)) {
                            const keyPath = storeName === 'musicFiles' || storeName === 'currentPlaylist'
                                ? 'id'
                                : 'name';
                            const options = storeName === 'musicFiles' || storeName === 'currentPlaylist'
                                ? { keyPath, autoIncrement: true }
                                : { keyPath };
                            db.createObjectStore(storeName, options);
                            console.log(`存储 ${storeName} 已创建`);
                        }
                    });
                };

                request.onsuccess = (event) => {
                    const db = event.target.result;
                    const missingStores = this.STORES.filter(s => !db.objectStoreNames.contains(s));
                    if (missingStores.length > 0) {
                        console.log('缺少存储:', missingStores, '，使用版本', version + 1, '重新打开');
                        db.close();
                        version++;
                        tryOpen();
                        return;
                    }
                    resolve(db);
                };
            };
            tryOpen();
        });
    }

    initLyricsDisplay() {
        this.lyrics = [];
        this.currentLyricIndex = 0;
        this.lyricsContainer = document.getElementById('lyrics-area-content');

        // 音频时间更新时更新歌词
        this.audio.addEventListener('timeupdate', () => {
            this.updateLyrics();
        });
    }

    // File System Access API values() polyfill
    async* values(iterator) {
        for await (const value of iterator) {
            yield value;
        }
    }

    // 计算文件的 SHA-256 哈希值
    async calculateFileHash(file) {
        // 检查 Web Crypto API 是否可用
        if (!crypto || !crypto.subtle || typeof crypto.subtle.digest !== 'function') {
            return null;
        }

        try {
            const buffer = await file.arrayBuffer();
            const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
            const hashArray = Array.from(new Uint8Array(hashBuffer));
            return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
        } catch (err) {
            console.error('计算哈希失败:', err);
            return null;
        }
    }

    // 获取音频文件的时长
    async getAudioDuration(file) {
        try {
            const url = URL.createObjectURL(file);
            return new Promise((resolve) => {
                const audio = new Audio();
                audio.addEventListener('loadedmetadata', () => {
                    URL.revokeObjectURL(url);
                    resolve(audio.duration);
                });
                audio.addEventListener('error', () => {
                    URL.revokeObjectURL(url);
                    resolve(null);
                });
                audio.src = url;
            });
        } catch (err) {
            console.error('获取时长失败:', err);
            return null;
        }
    }

    // 生成唯一标识：优先路径+文件名，没有路径则用哈希值+文件名
    generateUniqueKey(song) {
        if (song.relativePath && song.relativePath !== song.name) {
            return `${song.relativePath}|${song.name}`.toLowerCase();
        }
        if (song.hash) {
            return `${song.hash}|${song.name}`.toLowerCase();
        }
        return `${song.name}|${song.size}|${song.type}`.toLowerCase();
    }

    // 保存本地歌曲库到localStorage
    saveMusicLibrary() {
        try {
            localStorage.setItem('musicLibrary', JSON.stringify(this.musicLibrary));
            console.log('本地歌曲库已保存');
        } catch (err) {
            console.error('保存失败:', err);
        }
    }

    // 统一的数据库操作：确保存储存在
    async withStore(storeName, mode, callback) {
        const db = await this.initDB();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(storeName, mode);
            const store = transaction.objectStore(storeName);
            const result = callback(store);
            if (result instanceof Promise) {
                result.then(resolve).catch(reject);
            } else {
                resolve(result);
            }
        });
    }

    // 保存本地歌曲库到IndexedDB
    async saveMusicLibrary() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            // 先计算所有缺失的哈希值
            Promise.all(this.musicLibrary.map(async song => {
                if (!song.hash && song.file) {
                    song.hash = await this.calculateFileHash(song.file);
                }
                return song;
            })).then(songsWithHash => {
                const request = indexedDB.open(this.DB_NAME);
                request.onsuccess = (event) => {
                    const db = event.target.result;
                    const transaction = db.transaction(['musicFiles'], 'readwrite');
                    const store = transaction.objectStore('musicFiles');

                    const promises = songsWithHash.map(song => {
                        return new Promise((res, rej) => {
                            const req = store.add({
                                name: song.name,
                                relativePath: song.relativePath || song.name,
                                artist: song.artist,
                                album: song.album,
                                genre: song.genre,
                                duration: song.duration,
                                type: song.file?.type,
                                file: song.file,
                                lrcFile: song.lrcFile || null,
                                hash: song.hash
                            });
                            req.onsuccess = () => res();
                            req.onerror = () => rej(req.error);
                        });
                    });

                    Promise.all(promises).then(() => {
                        console.log('本地歌曲库已保存到IndexedDB');
                        resolve();
                    }).catch(reject);
                };
                request.onerror = () => reject(request.error);
            }).catch(reject);
        });
    }

    // 从IndexedDB加载本地歌曲库
    async loadMusicLibrary() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME);
            request.onsuccess = (event) => {
                const db = event.target.result;
                const transaction = db.transaction(['musicFiles'], 'readonly');
                const store = transaction.objectStore('musicFiles');
                const getAllRequest = store.getAll();

                getAllRequest.onsuccess = async () => {
                    const songs = getAllRequest.result;
                    if (songs && songs.length > 0) {
                        // 计算缺失的哈希值
                        const songsWithHash = await Promise.all(songs.map(async song => {
                            try {
                                // 如果没有哈希值，计算它
                                if (!song.hash && song.file) {
                                    song.hash = await this.calculateFileHash(song.file);
                                }

                                return {
                                    ...song,
                                    url: URL.createObjectURL(song.file)
                                };
                            } catch (err) {
                                console.error('加载歌曲失败:', song.name, err);
                                return null;
                            }
                        }));

                        this.musicLibrary = songsWithHash.filter(song => song !== null);

                        console.log(`已从IndexedDB加载 ${this.musicLibrary.length} 首歌曲`);
                    }
                    resolve();
                };
                getAllRequest.onerror = () => reject(getAllRequest.error);
            };
            request.onerror = () => reject(request.error);
        });
    }

    // 保存歌单到IndexedDB
    async savePlaylists() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME);
            request.onsuccess = (event) => {
                const db = event.target.result;
                const transaction = db.transaction(['playlists'], 'readwrite');
                const store = transaction.objectStore('playlists');
                store.clear();
                for (const [name, playlist] of Object.entries(this.playlists)) {
                    store.add({ name: name, songs: playlist.songs });
                }
                transaction.oncomplete = () => {
                    console.log('歌单已保存到IndexedDB');
                    resolve();
                };
                transaction.onerror = () => reject(transaction.error);
            };
            request.onerror = () => reject(request.error);
        });
    }

    // 从IndexedDB加载歌单
    async loadPlaylists() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME);
            request.onsuccess = (event) => {
                const db = event.target.result;
                const transaction = db.transaction(['playlists'], 'readonly');
                const store = transaction.objectStore('playlists');
                const getAllRequest = store.getAll();

                getAllRequest.onsuccess = () => {
                    const playlists = getAllRequest.result;
                    this.playlists = {};
                    if (playlists && playlists.length > 0) {
                        playlists.forEach(p => {
                            this.playlists[p.name] = { songs: p.songs || [] };
                        });
                        console.log(`已从IndexedDB加载 ${Object.keys(this.playlists).length} 个歌单`);
                    }
                    resolve();
                };
                getAllRequest.onerror = () => reject(getAllRequest.error);
            };
            request.onerror = () => reject(request.error);
        });
    }

    // 保存当前播放列表到IndexedDB
    async saveCurrentPlaylist() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME);
            request.onsuccess = (event) => {
                const db = event.target.result;
                const transaction = db.transaction(['currentPlaylist'], 'readwrite');
                const store = transaction.objectStore('currentPlaylist');
                store.clear();
                this.currentPlaylistIndices.forEach(songIndex => {
                    store.add({ songIndex: songIndex });
                });
                transaction.oncomplete = () => {
                    console.log('当前播放列表已保存');
                    resolve();
                };
                transaction.onerror = () => reject(transaction.error);
            };
            request.onerror = () => reject(request.error);
        });
    }

    // 从IndexedDB加载当前播放列表
    async loadCurrentPlaylist() {
        await this.initDB();
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.DB_NAME);
            request.onsuccess = (event) => {
                const db = event.target.result;
                const transaction = db.transaction(['currentPlaylist'], 'readonly');
                const store = transaction.objectStore('currentPlaylist');
                const getAllRequest = store.getAll();

                getAllRequest.onsuccess = () => {
                    const items = getAllRequest.result;
                    this.currentPlaylistIndices = items.map(item => item.songIndex).filter(i => i !== undefined);

                    // 根据索引重建播放列表
                    this.playlist = [];
                    this.currentPlaylistIndices.forEach(songIndex => {
                        const song = this.musicLibrary[songIndex];
                        if (song) {
                            this.playlist.push({
                                name: song.name,
                                url: song.url,
                                artist: song.artist,
                                album: song.album,
                                genre: song.genre,
                                duration: null
                            });
                        }
                    });

                    resolve();
                };
                getAllRequest.onerror = () => reject(getAllRequest.error);
            };
            request.onerror = () => reject(request.error);
        });
    }

    initElements() {
        this.elements = {
            playBtn: document.querySelector('.play-btn'),
            prevBtn: document.querySelector('.prev-btn'),
            nextBtn: document.querySelector('.next-btn'),
            modeBtn: document.querySelector('.mode-btn'),
            volumeSlider: document.querySelector('.volume-slider'),
            progressBar: document.querySelector('.progress-bar'),
            progressFilled: document.querySelector('.progress-filled'),
            currentTime: document.querySelector('.current-time'),
            duration: document.querySelector('.duration'),
            songTitleDisplay: document.querySelector('.song-title-display'),
            playlistElement: document.getElementById('playlist'),
            scanMusicBtn: document.getElementById('scan-music'),
            menuBtn: document.getElementById('menu-btn'),
            menuDropdown: document.getElementById('menu-dropdown'),
            togglePanelsBtn: document.querySelector('.toggle-panels-btn'),
            tabPlaylist: document.getElementById('tab-playlist'),
            tabPlaylists: document.getElementById('tab-playlists'),
            tabLibrary: document.getElementById('tab-library'),
            tabPlaylistBtn: document.querySelector('.tab-btn[data-tab="playlist"]'),
            tabPlaylistsBtn: document.querySelector('.tab-btn[data-tab="playlists"]'),
            tabLibraryBtn: document.querySelector('.tab-btn[data-tab="library"]'),
            albumArt: document.getElementById('album-art'),
            albumPlaceholder: document.getElementById('album-placeholder'),
            lyricsArea: document.getElementById('lyrics-area'),
        };
    }

    bindEvents() {
        // 播放控制事件
        if (this.elements.playBtn) {
            this.elements.playBtn.addEventListener('click', () => this.togglePlay());
        }
        if (this.elements.prevBtn) {
            this.elements.prevBtn.addEventListener('click', () => this.prev());
        }
        if (this.elements.nextBtn) {
            this.elements.nextBtn.addEventListener('click', () => this.next());
        }
        if (this.elements.modeBtn) {
            this.elements.modeBtn.addEventListener('click', () => this.togglePlayMode());
        }
        if (this.elements.togglePanelsBtn) {
            this.elements.togglePanelsBtn.addEventListener('click', () => this.togglePanels());
        }
        if (this.elements.volumeSlider) {
            this.elements.volumeSlider.addEventListener('input', (e) => this.setVolume(e.target.value));
        }
        if (this.elements.progressBar) {
            this.elements.progressBar.addEventListener('click', (e) => this.setProgress(e));
        }

        // tab切换事件
        if (this.elements.tabPlaylistBtn) {
            this.elements.tabPlaylistBtn.addEventListener('click', () => this.showTab('playlist'));
        }
        if (this.elements.tabPlaylistsBtn) {
            this.elements.tabPlaylistsBtn.addEventListener('click', () => this.showTab('playlists'));
        }
        if (this.elements.tabLibraryBtn) {
            this.elements.tabLibraryBtn.addEventListener('click', () => this.showTab('library'));
        }

        // 专辑封面/歌词切换
        if (this.elements.albumArt) {
            this.elements.albumArt.addEventListener('click', () => this.toggleAlbumLyrics());
        }
        if (this.elements.lyricsArea) {
            this.elements.lyricsArea.addEventListener('click', () => this.toggleAlbumLyrics());
        }

        // 音频事件
        this.audio.addEventListener('loadedmetadata', () => this.updateDuration());
        this.audio.addEventListener('timeupdate', () => this.updateProgress());
        this.audio.addEventListener('ended', () => this.handleEnded());
        this.audio.addEventListener('error', () => this.handleAudioError());

        // 菜单功能
        this.initMenu();

        // 面板功能
        this.initPanels();
    }

    togglePlay() {
        if (this.playlist.length === 0) return;

        if (this.isPlaying) {
            this.audio.pause();
            this.elements.playBtn.textContent = '▶';
        } else {
            this.audio.play().catch(e => console.log('播放失败，可能需要用户交互'));
            this.elements.playBtn.textContent = '⏸';
        }

        this.isPlaying = !this.isPlaying;
        this.updateAlbumArtAnimation();
        this.savePlaybackState();
    }

    play(index) {
        if (index < 0 || index >= this.playlist.length) return;

        this.currentIndex = index;
        const song = this.playlist[index];
        this.audio.src = song.url;
        this.audio.load();

        // 更新UI - 标题栏显示歌曲名和艺术家
        this.elements.songTitleDisplay.textContent = `${song.name} - ${song.artist || '未知艺术家'}`;

        // 更新播放列表高亮
        this.updatePlaylistHighlight();

        // 保存播放状态
        this.savePlaybackState();

        // 自动播放
        if (this.isPlaying) {
            this.audio.play();
        }

        // 自动加载歌词
        this.loadLyrics(song.name);
    }

    prev() {
        if (this.playlist.length === 0) return;

        let newIndex;
        if (this.playMode === 'random') {
            newIndex = Math.floor(Math.random() * this.playlist.length);
        } else {
            newIndex = this.currentIndex - 1;
            if (newIndex < 0) {
                newIndex = this.playlist.length - 1;
            }
        }

        this.play(newIndex);
    }

    next() {
        if (this.playlist.length === 0) return;

        let newIndex;
        if (this.playMode === 'random') {
            newIndex = Math.floor(Math.random() * this.playlist.length);
        } else if (this.playMode === 'single') {
            newIndex = this.currentIndex;
        } else {
            newIndex = this.currentIndex + 1;
            if (newIndex >= this.playlist.length) {
                newIndex = 0;
            }
        }

        this.play(newIndex);
    }

    togglePlayMode() {
        const modes = ['list', 'single', 'random'];
        const modeIcons = ['🔁', '🔂', '🔀'];
        const modeNames = ['列表循环', '单曲循环', '随机播放'];

        const currentIndex = modes.indexOf(this.playMode);
        const nextIndex = (currentIndex + 1) % modes.length;

        this.playMode = modes[nextIndex];
        this.elements.modeBtn.textContent = modeIcons[nextIndex];
        this.elements.modeBtn.title = modeNames[nextIndex];
    }

    setVolume(volume) {
        this.volume = volume;
        this.audio.volume = volume;
    }

    setProgress(e) {
        const width = this.elements.progressBar.clientWidth;
        const clickX = e.offsetX;
        const duration = this.audio.duration;

        this.audio.currentTime = (clickX / width) * duration;
    }

    updateProgress() {
        const currentTime = this.audio.currentTime;
        const duration = this.audio.duration;

        if (duration) {
            const progressPercent = (currentTime / duration) * 100;
            this.elements.progressFilled.style.width = `${progressPercent}%`;
            this.elements.currentTime.textContent = this.formatTime(currentTime);
        }
    }

    updateDuration() {
        this.elements.duration.textContent = this.formatTime(this.audio.duration);
    }

    formatTime(seconds) {
        const min = Math.floor(seconds / 60);
        const sec = Math.floor(seconds % 60);
        return `${min}:${sec < 10 ? '0' : ''}${sec}`;
    }

    updatePlaylistHighlight() {
        const items = this.elements.playlistElement.querySelectorAll('.playlist-item');
        items.forEach((item, index) => {
            if (index === this.currentIndex) {
                item.classList.add('playing');
            } else {
                item.classList.remove('playing');
            }
        });
    }

    updateAlbumArtAnimation() {
        const albumArt = document.querySelector('.album-placeholder');
        if (albumArt) {
            if (this.isPlaying) {
                albumArt.classList.add('playing');
            } else {
                albumArt.classList.remove('playing');
            }
        }
    }

    // 切换专辑封面和歌词显示
    toggleAlbumLyrics() {
        const albumArt = this.elements.albumArt;
        const lyricsArea = this.elements.lyricsArea;
        if (albumArt && lyricsArea) {
            albumArt.classList.toggle('hidden');
            lyricsArea.classList.toggle('hidden');

            // 切换到歌词视图时，确保当前歌词可见
            if (!lyricsArea.classList.contains('hidden')) {
                const activeLine = this.lyricsContainer?.querySelector('.lyric-line.active');
                if (activeLine) {
                    setTimeout(() => {
                        this.scrollToActiveLyric();
                    }, 100);
                }
            }
        }
    }

    // 滚动到当前歌词（居中）
    scrollToActiveLyric() {
        const lyricsArea = this.elements.lyricsArea;
        if (!this.lyricsContainer || !lyricsArea) return;
        const activeLine = this.lyricsContainer.querySelector('.lyric-line.active');
        if (activeLine) {
            const offset = activeLine.offsetTop - lyricsArea.clientHeight / 2 + activeLine.clientHeight / 2;
            lyricsArea.scrollTop = offset;
        }
    }

    handleEnded() {
        if (this.playMode === 'single') {
            this.audio.currentTime = 0;
            this.audio.play();
        } else {
            this.next();
        }
    }

    handleAudioError() {
        alert('音频播放出错，请检查文件格式或重新选择文件');
    }

    // 切换菜单显示/隐藏
    toggleMenu() {
        const dropdown = this.elements.menuDropdown;
        dropdown.classList.toggle('hidden');
    }

    // 初始化菜单事件
    initMenu() {
        if (this.elements.menuBtn) {
            this.elements.menuBtn.addEventListener('click', () => this.toggleMenu());
        }

        // 初始化菜单内容
        this.initMenuContent();

        // 点击页面其他地方关闭菜单
        document.addEventListener('click', (e) => {
            const dropdown = this.elements.menuDropdown;
            const menuBtn = this.elements.menuBtn;
            if (dropdown && menuBtn && !dropdown.contains(e.target) && !menuBtn.contains(e.target)) {
                dropdown.classList.add('hidden');
            }
        });
    }

    initMenuContent() {
        const dropdown = this.elements.menuDropdown;
        if (!dropdown) return;

        dropdown.innerHTML = `
            <button class="menu-item" id="menu-select-lyrics-folder">选择歌词文件夹</button>
        `;

        document.getElementById('menu-select-lyrics-folder').addEventListener('click', () => {
            this.selectLyricsFolder();
        });
    }

    async selectLyricsFolder() {
        try {
            const dirHandle = await window.showDirectoryPicker();
            this.lyricsFolderHandle = dirHandle;
            localStorage.setItem('lyricsFolderName', dirHandle.name);
            alert(`歌词文件夹已设置为: ${dirHandle.name}`);
            this.elements.menuDropdown.classList.add('hidden');
        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error('选择歌词文件夹失败:', err);
            }
        }
    }

    // 切换面板显示/隐藏
    togglePanels() {
        const panels = document.getElementById('panels-container');
        const isHidden = panels.classList.contains('hidden');
        panels.classList.toggle('hidden');
        localStorage.setItem('panelsVisible', isHidden ? 'false' : 'true');
    }

    // 关闭面板
    closePanels() {
        const panels = document.getElementById('panels-container');
        panels.classList.add('hidden');
        localStorage.setItem('panelsVisible', 'false');
    }

    // 初始化面板事件
    initPanels() {
        // 关闭按钮
        const closeBtn = document.getElementById('panels-close');
        if (closeBtn) {
            closeBtn.onclick = () => this.closePanels();
        }

        // 点击遮罩区域关闭
        const panels = document.getElementById('panels-container');
        panels.onclick = (e) => {
            if (e.target === panels) {
                this.closePanels();
            }
        };

        // 扫描音乐按钮
        const scanMusicBtn = document.getElementById('scan-music');
        if (scanMusicBtn) {
            scanMusicBtn.onclick = () => this.scanMusic();
        }
    }

    // 切换显示的tab
    showTab(tabName) {
        // 隐藏所有tab内容
        document.querySelectorAll('.tab-content').forEach(el => {
            el.classList.remove('active');
        });

        // 移除所有tab按钮的active类
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.classList.remove('active');
        });

        // 显示指定的tab
        const targetTab = document.getElementById(`tab-${tabName}`);
        if (targetTab) {
            targetTab.classList.add('active');
        }

        // 激活对应的tab按钮
        const targetBtn = document.querySelector(`.tab-btn[data-tab="${tabName}"]`);
        if (targetBtn) {
            targetBtn.classList.add('active');
        }

        // 保存当前tab到配置
        localStorage.setItem('lastTab', tabName);
    }

    loadConfig() {
        const config = localStorage.getItem('musicPlayerConfig');
        if (config) {
            const parsedConfig = JSON.parse(config);
            this.volume = parsedConfig.volume || 1;
            if (this.elements.volumeSlider) {
                this.elements.volumeSlider.value = this.volume;
            }
        }

        // 加载面板显示状态
        const panels = document.getElementById('panels-container');
        if (panels) {
            const savedState = localStorage.getItem('panelsVisible');
            if (savedState === 'true') {
                panels.classList.remove('hidden');
            } else {
                panels.classList.add('hidden');
            }
        }

        // 加载上次显示的tab
        const lastTab = localStorage.getItem('lastTab') || 'playlist';
        this.showTab(lastTab);
    }

    saveConfig() {
        const config = {
            musicFolder: this.elements.musicFolder ? this.elements.musicFolder.value : '',
            lyricsFolder: this.elements.lyricsFolder ? this.elements.lyricsFolder.value : '',
            volume: this.volume
        };
        localStorage.setItem('musicPlayerConfig', JSON.stringify(config));
    }

    scanMusic() {
        // 由于浏览器安全限制，无法直接访问本地文件系统
        // 这里提供一个基于文件输入的方式来添加音乐
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '*/*';
        input.multiple = true;

        input.addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            console.log('选择的文件:', files);
            console.log('文件类型:', files.map(f => f.type));

            // 过滤出音频文件
            const audioFiles = files.filter(file => {
                console.log(`文件 ${file.name}: type=${file.type}, name=${file.name}`);
                return file.type.startsWith('audio/') || file.name.match(/\.(mp3|wav|ogg|m4a|flac|aac)$/i);
            });

            console.log('音频文件:', audioFiles);

            if (audioFiles.length > 0) {
                this.addFilesToLibrary(audioFiles);
            } else {
                alert('没有找到音频文件，请选择音频文件后再试');
            }
        });

        input.click();
    }

    renderPlaylist() {
        this.elements.playlistElement.innerHTML = '';

        this.playlist.forEach((song, index) => {
            const li = document.createElement('li');
            li.className = 'playlist-item';
            if (index === this.currentIndex) {
                li.classList.add('playing');
            }

            li.innerHTML = `
                <span class="song-number">${index + 1}.</span>
                <span class="song-name">${song.name}</span>
                <span class="song-duration">--:--</span>
            `;

            li.addEventListener('click', () => this.play(index));
            this.elements.playlistElement.appendChild(li);
        });
    }

    // 歌词处理
    loadLyrics(songName) {
        // 由于浏览器安全限制，需要用户手动加载歌词文件
        // 这里预留接口，实际使用时可扩展
        console.log('加载歌词:', songName);
    }

    // 扫描音乐目录
    scanMusicFolder() {
        // 扫描本地音乐目录的实现
        console.log('扫描音乐目录');
    }

    // 歌词显示
    showLyrics() {
        // 显示歌词的实现
        console.log('显示歌词');
    }

    // 从文件系统扫描音乐目录
    async scanMusicDirectory(directoryHandle) {
        const audioFiles = [];
        const files = [];

        // 递归遍历目录
        for await (const entry of values(directoryHandle.values())) {
            if (entry.kind === 'file') {
                if (entry.name.toLowerCase().match(/\.(mp3|wav|ogg|m4a|flac|aac)$/i)) {
                    files.push(entry);
                }
            } else if (entry.kind === 'directory') {
                const subFiles = await this.scanDirectoryRecursive(entry);
                files.push(...subFiles);
            }
        }

        // 创建音频文件对象
        for (const file of files) {
            const url = URL.createObjectURL(file);
            audioFiles.push({
                name: file.name.replace(/\.[^.]+$/, ''),
                url: url,
                artist: '未知艺术家',
                album: '未知专辑',
                genre: '未知流派',
                duration: null,
                file: file,
                handle: file
            });
        }

        this.musicLibrary = [...this.musicLibrary, ...audioFiles];
        return audioFiles;
    }

    async scanDirectoryRecursive(directoryHandle) {
        const files = [];
        for await (const entry of values(directoryHandle.values())) {
            if (entry.kind === 'file') {
                if (entry.name.toLowerCase().match(/\.(mp3|wav|ogg|m4a|flac|aac)$/i)) {
                    files.push(entry);
                }
            } else if (entry.kind === 'directory') {
                const subFiles = await this.scanDirectoryRecursive(entry);
                files.push(...subFiles);
            }
        }
        return files;
    }

    async selectMusicFolder() {
        // 使用文件选择器选择多个音乐文件
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'audio/*';
        input.multiple = true;

        input.addEventListener('change', (e) => {
            const files = Array.from(e.target.files);
            if (files.length > 0) {
                this.addFilesToLibrary(files);
            }
        });

        input.click();
    }

    async scanMusic() {
        console.log('scanMusic 被调用');

        const input = document.createElement('input');
        input.type = 'file';
        input.webkitdirectory = true;  // 支持选择文件夹
        input.multiple = true;
        input.accept = 'audio/*';

        console.log('创建 input 元素（支持选择文件夹）');

        input.addEventListener('change', (e) => {
            console.log('change 事件触发');
            const files = Array.from(e.target.files);
            console.log('选择的文件:', files);
            console.log('文件类型:', files.map(f => f.type));

            const audioFiles = files.filter(file => {
                return file.type.startsWith('audio/') || file.name.match(/\.(mp3|wav|ogg|m4a|flac|aac)$/i);
            });

            console.log('音频文件:', audioFiles);

            if (audioFiles.length > 0) {
                this.addFilesToLibrary(files);
            } else {
                alert('没有找到音频文件，请选择包含音乐文件的文件夹后再试');
            }
        });

        input.click();
        console.log('调用 input.click()');
    }

    // 添加文件到本地歌曲库
    async addFilesToLibrary(files) {
        const audioFiles = [];
        const lrcFiles = {};

        // 先收集所有lrc文件
        for (const file of files) {
            if (file.name.match(/\.lrc$/i)) {
                const key = file.name.replace(/\.lrc$/i, '').toLowerCase();
                lrcFiles[key] = file;
                console.log('找到lrc文件:', file.name, '-> key:', key);
            }
        }
        console.log('所有lrc文件keys:', Object.keys(lrcFiles));

        // 过滤音频文件并匹配lrc
        for (const file of files) {
            const isAudioType = file.type.startsWith('audio/');
            const isAudioByExt = file.name.match(/\.(mp3|wav|ogg|m4a|flac|aac)$/i);
            if (isAudioType || isAudioByExt) {
                const url = URL.createObjectURL(file);
                const baseName = file.name.replace(/\.[^.]+$/, '').toLowerCase();
                console.log('音频文件:', file.name, '-> baseName:', baseName, '-> lrcFile:', lrcFiles[baseName] ? '找到' : '未找到');
                audioFiles.push({
                    name: file.name.replace(/\.[^.]+$/, ''),
                    relativePath: file.webkitRelativePath || file.name,
                    url: url,
                    artist: '未知艺术家',
                    album: '未知专辑',
                    genre: '未知流派',
                    duration: null,
                    file: file,
                    lrcFile: lrcFiles[baseName] || null  // 关联的lrc文件
                });
            }
        }

        if (audioFiles.length > 0) {
            // 异步计算哈希值和时长
            const filesWithMeta = await Promise.all(audioFiles.map(async file => {
                // 计算哈希值（如果需要）
                const hash = file.webkitRelativePath
                    ? null
                    : await this.calculateFileHash(file.file);

                // 获取时长
                const duration = await this.getAudioDuration(file.file);

                return {
                    ...file,
                    hash: hash,
                    duration: duration
                };
            }));

            // 检查重复
            const existingKeys = new Set(this.musicLibrary.map(s => this.generateUniqueKey(s)));
            const newFiles = [];
            const duplicateNames = [];

            filesWithMeta.forEach(file => {
                const key = this.generateUniqueKey(file);
                if (existingKeys.has(key)) {
                    duplicateNames.push(file.name);
                } else {
                    newFiles.push(file);
                    existingKeys.add(key);
                }
            });

            // 只添加不重复的歌曲
            this.musicLibrary = [...this.musicLibrary, ...newFiles];

            if (newFiles.length > 0) {
                alert(`成功添加 ${newFiles.length} 首歌曲到本地歌曲库` + (duplicateNames.length > 0 ? `\n跳过 ${duplicateNames.length} 首重复歌曲` : ''));
                this.renderMusicLibrary();
                this.saveMusicLibrary().catch(err => console.error('保存失败:', err));
            } else if (duplicateNames.length > 0) {
                alert(`所有 ${audioFiles.length} 首歌曲都已存在，未添加任何新歌曲`);
            }
        } else {
            alert('没有找到音频文件');
        }
    }

    // 从本地歌曲库添加歌曲到播放列表
    addFromLibrary(indices) {
        if (!indices || indices.length === 0) {
            alert('请先选择歌曲');
            return;
        }

        indices.forEach(index => {
            const song = this.musicLibrary[index];
            if (song) {
                // 添加到播放列表
                this.playlist.push({
                    name: song.name,
                    url: song.url,
                    artist: song.artist,
                    album: song.album,
                    genre: song.genre,
                    duration: null
                });
                // 添加到索引列表
                this.currentPlaylistIndices.push(index);
            }
        });

        this.renderPlaylist();
        this.saveCurrentPlaylist().catch(err => console.error('保存播放列表失败:', err));
        alert(`已添加 ${indices.length} 首歌曲到播放列表`);
    }

    // 渲染本地音乐库
    renderMusicLibrary() {
        const libraryContainer = document.getElementById('library-container');
        if (!libraryContainer) return;

        // 创建本地歌曲库UI
        const filters = `
            <div class="library-filters">
                <input type="text" id="library-search" placeholder="搜索歌曲..." class="search-input">
                <select id="library-filter">
                    <option value="all">全部</option>
                    <option value="artist">按艺术家</option>
                    <option value="album">按专辑</option>
                    <option value="genre">按流派</option>
                </select>
            </div>
            <div class="library-content" id="library-content"></div>
        `;

        libraryContainer.innerHTML = `
            <div class="library-section">
                <div class="library-actions">
                    <div class="action-group-left">
                        <button id="select-all" class="btn-small">全选</button>
                        <button id="deselect-all" class="btn-small">取消</button>
                        <button id="invert-select" class="btn-small">反选</button>
                    </div>
                    <div class="action-group-right">
                        <button id="add-to-playlist" class="btn-small">添加到播放列表</button>
                        <button id="add-to-playlist-btn" class="btn-small">添加到歌单</button>
                        <button id="scan-music" class="btn-small">🎵 扫描音乐</button>
                    </div>
                </div>
                ${filters}
            </div>
            <div class="library-songs" id="library-songs"></div>
        `;

        // 更新tab标签显示数量
        const tabLibraryBtn = document.querySelector('.tab-btn[data-tab="library"]');
        if (tabLibraryBtn) {
            tabLibraryBtn.textContent = `歌曲库(${this.musicLibrary.length})`;
        }

        // 绑定事件
        document.getElementById('library-search').addEventListener('input', (e) => {
            this.filterMusicLibrary(e.target.value);
        });

        document.getElementById('select-all').addEventListener('click', () => {
            this.selectAllSongs();
        });

        document.getElementById('deselect-all').addEventListener('click', () => {
            this.deselectAllSongs();
        });

        document.getElementById('invert-select').addEventListener('click', () => {
            this.invertSelectSongs();
        });

        document.getElementById('add-to-playlist').addEventListener('click', () => {
            this.addSelectedToPlaylist();
        });

        document.getElementById('add-to-playlist-btn').addEventListener('click', () => {
            this.openAddToLibraryPlaylistModal();
        });

        document.getElementById('scan-music').addEventListener('click', () => {
            this.scanMusic();
        });

        this.filterMusicLibrary('');
    }

    // 全选
    selectAllSongs() {
        const checkboxes = document.querySelectorAll('.library-songs .song-checkbox');
        checkboxes.forEach(cb => cb.checked = true);
    }

    // 取消全选
    deselectAllSongs() {
        const checkboxes = document.querySelectorAll('.library-songs .song-checkbox');
        checkboxes.forEach(cb => cb.checked = false);
    }

    // 反选
    invertSelectSongs() {
        const checkboxes = document.querySelectorAll('.library-songs .song-checkbox');
        checkboxes.forEach(cb => cb.checked = !cb.checked);
    }

    // 清空选中状态
    clearSongSelection() {
        this.deselectAllSongs();
    }

    filterMusicLibrary(query) {
        const filterType = document.getElementById('library-filter')?.value || 'all';
        const filtered = this.musicLibrary.filter(song => {
            const matchesQuery = song.name.toLowerCase().includes(query.toLowerCase()) ||
                               song.artist.toLowerCase().includes(query.toLowerCase());
            // 按艺术家、专辑、流派筛选
            if (filterType !== 'all') {
                const filterValue = document.getElementById(`filter-${filterType}`)?.value || '';
                return matchesQuery && song[filterType]?.toLowerCase().includes(filterValue.toLowerCase());
            }
            return matchesQuery;
        });

        this.renderFilteredSongs(filtered, filterType);
    }

    renderFilteredSongs(songs, filterType) {
        const container = document.getElementById('library-songs');
        if (!container) return;

        container.innerHTML = '';

        if (songs.length === 0) {
            container.innerHTML = '<p class="no-results">没有找到歌曲</p>';
            return;
        }

        const songItems = songs.map((song, index) => {
            // 生成路径预览
            let pathPreview = '';
            if (song.relativePath && song.relativePath !== song.name) {
                const pathParts = song.relativePath.split('/');
                if (pathParts.length > 1) {
                    pathPreview = pathParts.slice(-2).join('/');
                } else {
                    pathPreview = song.relativePath;
                }
            }

            return `
                <div class="library-song-item" data-index="${index}">
                    <input type="checkbox" class="song-checkbox" data-index="${index}">
                    <div class="song-info">
                        <span class="song-name">${song.name}</span>
                        <div class="song-details">
                            ${pathPreview ? `<span class="song-path" title="路径：${song.relativePath}">${pathPreview}</span>` : ''}
                            <span class="song-artist" title="艺术家：${song.artist}">${song.artist}</span>
                            <span class="song-album" title="专辑：${song.album}">${song.album}</span>
                            <span class="song-genre" title="流派：${song.genre}">${song.genre}</span>
                            <span class="song-duration" title="时长：${song.duration ? this.formatTime(song.duration) : '加载中...'}">${song.duration ? this.formatTime(song.duration) : '加载中...'}</span>
                        </div>
                    </div>
                    ${filterType !== 'all' ? `<span class="song-${filterType}">${song[filterType]}</span>` : ''}
                </div>
            `;
        }).join('');

        container.innerHTML = songItems;

        // 绑定点击事件
        container.querySelectorAll('.library-song-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.type !== 'checkbox') {
                    const checkbox = item.querySelector('.song-checkbox');
                    checkbox.checked = !checkbox.checked;
                }
            });
        });

        // 按艺术家、专辑、流派筛选
        if (filterType !== 'all') {
            const uniqueValues = [...new Set(songs.map(s => s[filterType]))];
            const select = document.getElementById(`filter-${filterType}`);
            if (select) {
                select.innerHTML = `<option value="">全部 ${filterType}</option>` +
                    uniqueValues.map(v => `<option value="${v}">${v}</option>`).join('');
            }
        }
    }

    // 获取所有艺术家
    getArtists() {
        return [...new Set(this.musicLibrary.map(s => s.artist).filter(a => a && a !== '未知艺术家'))].sort();
    }

    // 获取所有专辑
    getAlbums() {
        return [...new Set(this.musicLibrary.map(s => s.album).filter(a => a && a !== '未知专辑'))].sort();
    }

    // 获取所有流派
    getGenres() {
        return [...new Set(this.musicLibrary.map(s => s.genre).filter(g => g && g !== '未知流派'))].sort();
    }

    // 从本地歌曲库添加歌曲到播放列表
    addFromLibrary(indices) {
        if (!indices || indices.length === 0) {
            alert('请先选择歌曲');
            return;
        }

        indices.forEach(index => {
            const song = this.musicLibrary[index];
            if (song) {
                this.playlist.push({
                    name: song.name,
                    url: song.url,
                    artist: song.artist,
                    album: song.album,
                    genre: song.genre,
                    duration: null
                });
            }
        });

        this.renderPlaylist();
        alert(`已添加 ${indices.length} 首歌曲到播放列表`);
    }

    // 添加选中的歌曲到播放列表
    addSelectedToPlaylist() {
        const checkboxes = document.querySelectorAll('.library-songs .song-checkbox:checked');
        const indices = Array.from(checkboxes).map(cb => parseInt(cb.dataset.index));

        if (indices.length === 0) {
            alert('请先选择歌曲');
            return;
        }

        // 更新currentPlaylistIndices
        indices.forEach(index => {
            if (!this.currentPlaylistIndices.includes(index)) {
                this.currentPlaylistIndices.push(index);
            }
        });

        this.addFromLibrary(indices);
        this.saveCurrentPlaylist().catch(err => console.error('保存失败:', err));
    }

    // 打开添加到歌单的弹窗（从本地歌曲库）
    openAddToLibraryPlaylistModal() {
        const checkboxes = document.querySelectorAll('.library-songs .song-checkbox:checked');
        const indices = Array.from(checkboxes).map(cb => parseInt(cb.dataset.index));

        if (indices.length === 0) {
            alert('请先选择歌曲');
            return;
        }

        const playlistNames = Object.keys(this.playlists);
        if (playlistNames.length === 0) {
            alert('请先创建歌单');
            return;
        }

        const html = `
            <div class="modal-overlay" id="modal-overlay">
                <div class="modal">
                    <div class="modal-header">
                        <h3>添加到歌单</h3>
                        <button class="btn-close">×</button>
                    </div>
                    <div class="modal-body">
                        <select id="target-playlist" class="form-select">
                            ${playlistNames.map(n => `<option value="${n}">${n}</option>`).join('')}
                        </select>
                        <button id="confirm-add-to-playlist" class="btn-primary">添加</button>
                    </div>
                </div>
            </div>
        `;

        document.body.insertAdjacentHTML('beforeend', html);

        document.querySelector('.btn-close').addEventListener('click', () => this.closeModal());
        document.getElementById('modal-overlay').addEventListener('click', (e) => {
            if (e.target.id === 'modal-overlay') this.closeModal();
        });
        document.getElementById('confirm-add-to-playlist').addEventListener('click', () => {
            const targetPlaylist = document.getElementById('target-playlist').value;
            indices.forEach(idx => {
                if (!this.playlists[targetPlaylist].songs.includes(idx)) {
                    this.playlists[targetPlaylist].songs.push(idx);
                }
            });
            this.savePlaylists();
            alert(`已添加 ${indices.length} 首歌曲到 "${targetPlaylist}"`);
            this.closeModal();
            this.renderPlaylists();
            this.clearSongSelection();
        });
    }

    // 创建歌单
    createPlaylist(name) {
        if (!name.trim()) {
            alert('请输入歌单名称');
            return;
        }

        if (this.playlists[name]) {
            alert('该歌单已存在');
            return;
        }

        this.playlists[name] = { songs: [] };
        this.renderPlaylists();
        this.savePlaylists();
        alert(`歌单 "${name}" 创建成功`);
    }

    // 删除歌单
    deletePlaylist(name) {
        if (!this.playlists[name]) {
            return;
        }

        if (confirm(`确定要删除歌单 "${name}" 吗？`)) {
            delete this.playlists[name];
            this.renderPlaylists();
            this.savePlaylists();
        }
    }

    // 重命名歌单
    async renamePlaylist(oldName, newName) {
        if (!this.playlists[oldName]) {
            return;
        }

        const playlist = this.playlists[oldName];
        delete this.playlists[oldName];
        this.playlists[newName] = playlist;
        this.renderPlaylists();
        this.savePlaylists();
    }

    // 渲染歌单列表
    renderPlaylists() {
        const playlistsContainer = document.getElementById('playlists-container');
        if (!playlistsContainer) return;

        playlistsContainer.innerHTML = `
            <div class="playlists-section">
                <h3>📋 歌单列表</h3>
                <div class="playlist-actions">
                    <input type="text" id="new-playlist-name" placeholder="新歌单名称">
                    <button id="create-playlist" class="btn-small">创建</button>
                </div>
                <div class="playlists-list" id="playlists-list"></div>
            </div>
            <div class="playlist-detail hidden" id="playlist-detail">
                <div class="playlist-detail-header">
                    <button class="btn-back" id="btn-back">← 返回</button>
                    <h3 id="detail-playlist-name"></h3>
                </div>
                <div class="playlist-songs" id="playlist-songs"></div>
            </div>
        `;

        const playlistsList = document.getElementById('playlists-list');
        playlistsList.innerHTML = '';

        if (Object.keys(this.playlists).length === 0) {
            playlistsList.innerHTML = '<p class="no-results">还没有歌单，请创建新歌单</p>';
        }

        Object.keys(this.playlists).forEach(name => {
            const playlist = this.playlists[name];
            const playlistItem = document.createElement('div');
            playlistItem.className = 'playlist-item';
            playlistItem.innerHTML = `
                <div class="playlist-info playlist-name-btn" data-playlist="${name}">
                    <span class="playlist-name">${name}</span>
                    <span class="playlist-count">${playlist.songs.length} 首歌曲</span>
                </div>
                <div class="playlist-actions-mini">
                    <button class="btn-small btn-icon" data-playlist="${name}" data-action="play">▶</button>
                    <button class="btn-small btn-icon" data-playlist="${name}" data-action="play-shuffle">🔀</button>
                    <button class="btn-small btn-icon" data-playlist="${name}" data-action="delete">🗑</button>
                </div>
            `;

            // 点击歌单名称查看详情
            playlistItem.querySelector('.playlist-name-btn').addEventListener('click', () => {
                this.showPlaylistDetail(name);
            });

            playlistItem.querySelector('[data-action="play"]').addEventListener('click', () => {
                this.playPlaylist(name);
            });

            playlistItem.querySelector('[data-action="play-shuffle"]').addEventListener('click', () => {
                this.playPlaylist(name, true);
            });

            playlistItem.querySelector('[data-action="delete"]').addEventListener('click', () => {
                this.deletePlaylist(name);
            });

            playlistsList.appendChild(playlistItem);
        });

        // 创建歌单按钮
        document.getElementById('create-playlist').addEventListener('click', () => {
            const name = document.getElementById('new-playlist-name').value;
            this.createPlaylist(name);
            document.getElementById('new-playlist-name').value = '';
        });

        // 返回按钮
        document.getElementById('btn-back').addEventListener('click', () => {
            this.hidePlaylistDetail();
        });
    }

    // 显示歌单详情
    showPlaylistDetail(name) {
        const playlistsList = document.getElementById('playlists-list');
        const playlistDetail = document.getElementById('playlist-detail');
        const detailName = document.getElementById('detail-playlist-name');
        const playlistSongs = document.getElementById('playlist-songs');

        const playlist = this.playlists[name];
        if (!playlist) return;

        playlistsList.classList.add('hidden');
        playlistDetail.classList.remove('hidden');
        detailName.textContent = name;

        playlistSongs.innerHTML = '';
        if (playlist.songs.length === 0) {
            playlistSongs.innerHTML = '<p class="no-results">歌单为空</p>';
            return;
        }

        playlist.songs.forEach((songIndex, idx) => {
            const song = this.musicLibrary[songIndex];
            if (!song) return;

            const songItem = document.createElement('div');
            songItem.className = 'playlist-song-item';
            songItem.innerHTML = `
                <span class="song-name">${song.name}</span>
                <span class="song-artist">${song.artist}</span>
                <button class="btn-delete-song" data-index="${idx}" title="删除">×</button>
            `;

            songItem.querySelector('.btn-delete-song').addEventListener('click', () => {
                this.removeSongFromPlaylist(name, idx);
            });

            songItem.addEventListener('click', () => {
                this.playPlaylistSong(name, idx);
            });

            playlistSongs.appendChild(songItem);
        });
    }

    // 隐藏歌单详情
    hidePlaylistDetail() {
        const playlistsList = document.getElementById('playlists-list');
        const playlistDetail = document.getElementById('playlist-detail');
        playlistsList.classList.remove('hidden');
        playlistDetail.classList.add('hidden');
    }

    // 从歌单中删除歌曲
    removeSongFromPlaylist(playlistName, songIndex) {
        const playlist = this.playlists[playlistName];
        if (!playlist) return;

        playlist.songs.splice(songIndex, 1);
        this.savePlaylists();
        this.showPlaylistDetail(playlistName); // 刷新显示
    }

    // 播放歌单中的指定歌曲
    playPlaylistSong(playlistName, songIndex) {
        const playlist = this.playlists[playlistName];
        if (!playlist || !playlist.songs[songIndex]) return;

        this.playlist = [];
        this.currentPlaylistIndices = [];

        playlist.songs.forEach(songIndex => {
            const song = this.musicLibrary[songIndex];
            if (song) {
                this.playlist.push({
                    name: song.name,
                    url: song.url,
                    artist: song.artist,
                    album: song.album,
                    genre: song.genre,
                    duration: null
                });
                this.currentPlaylistIndices.push(songIndex);
            }
        });

        this.renderPlaylist();
        this.play(songIndex);
    }

    // 从歌单添加歌曲
    openAddToPlaylistModal(playlistName) {
        const playlist = this.playlists[playlistName];
        if (!playlist) return;

        const songs = this.musicLibrary.map((song, index) => ({
            name: song.name,
            index: index
        }));

        const html = `
            <div class="modal-overlay" id="modal-overlay">
                <div class="modal">
                    <div class="modal-header">
                        <h3>添加歌曲到 "${playlistName}"</h3>
                        <button class="btn-close" data-close>×</button>
                    </div>
                    <div class="modal-body">
                        <select id="playlist-song-select" class="form-select">
                            ${songs.map(s => `<option value="${s.index}">${s.name}</option>`).join('')}
                        </select>
                        <button id="add-song-to-playlist" class="btn-primary">添加</button>
                    </div>
                </div>
            </div>
        `;

        document.body.insertAdjacentHTML('beforeend', html);

        document.getElementById('add-song-to-playlist').addEventListener('click', () => {
            const songIndex = parseInt(document.getElementById('playlist-song-select').value);
            this.playlists[playlistName].songs.push(songIndex);
            this.savePlaylists();
            alert(`已添加歌曲到 "${playlistName}"`);
            this.renderPlaylists();
            this.closeModal();
        });

        document.getElementById('modal-overlay').addEventListener('click', (e) => {
            if (e.target.id === 'modal-overlay') {
                this.closeModal();
            }
        });

        document.querySelector('.btn-close').addEventListener('click', () => {
            this.closeModal();
        });
    }

    closeModal() {
        const overlay = document.getElementById('modal-overlay');
        if (overlay) overlay.remove();
    }

    // 打开重命名歌单弹窗
    openRenamePlaylistModal(oldName) {
        const html = `
            <div class="modal-overlay" id="modal-overlay">
                <div class="modal">
                    <div class="modal-header">
                        <h3>重命名歌单 "${oldName}"</h3>
                        <button class="btn-close" data-close>×</button>
                    </div>
                    <div class="modal-body">
                        <input type="text" id="playlist-new-name" class="form-input" placeholder="新歌单名称" value="${oldName}">
                        <button id="rename-playlist" class="btn-primary">确定</button>
                    </div>
                </div>
            </div>
        `;

        document.body.insertAdjacentHTML('beforeend', html);

        document.getElementById('rename-playlist').addEventListener('click', () => {
            const newName = document.getElementById('playlist-new-name').value.trim();
            if (newName && newName !== oldName) {
                this.renamePlaylist(oldName, newName);
                alert(`已重命名为 "${newName}"`);
            }
            this.closeModal();
        });

        document.getElementById('modal-overlay').addEventListener('click', (e) => {
            if (e.target.id === 'modal-overlay') {
                this.closeModal();
            }
        });

        document.querySelector('.btn-close').addEventListener('click', () => {
            this.closeModal();
        });

        // 自动聚焦输入框
        document.getElementById('playlist-new-name').select();
    }

    // 播放歌单
    playPlaylist(name, shuffle = false) {
        const playlist = this.playlists[name];
        if (!playlist || playlist.songs.length === 0) {
            alert('歌单为空');
            return;
        }

        // 创建新播放列表和索引
        this.playlist = [];
        this.currentPlaylistIndices = [];

        playlist.songs.forEach(songIndex => {
            const song = this.musicLibrary[songIndex];
            if (song) {
                this.playlist.push({
                    name: song.name,
                    url: song.url,
                    artist: song.artist,
                    album: song.album,
                    genre: song.genre,
                    duration: null
                });
                this.currentPlaylistIndices.push(songIndex);
            }
        });

        if (shuffle) {
            // 随机打乱
            const combined = this.playlist.map((song, i) => ({ song, index: this.currentPlaylistIndices[i] }));
            combined.sort(() => Math.random() - 0.5);
            this.playlist = combined.map(c => c.song);
            this.currentPlaylistIndices = combined.map(c => c.index);
        }

        this.renderPlaylist();
        this.play(0);
    }

    // 从播放列表删除歌曲
    removeFromPlaylist(index) {
        if (index < 0 || index >= this.playlist.length) return;

        const removedSong = this.playlist[index];
        this.playlist.splice(index, 1);
        this.currentPlaylistIndices.splice(index, 1);

        // 如果删除的是当前播放或之前的歌曲，调整索引
        if (index < this.currentIndex) {
            this.currentIndex--;
        } else if (index === this.currentIndex) {
            // 如果删除的是当前播放的歌曲，播放下一首或停止
            if (this.playlist.length > 0) {
                if (this.currentIndex >= this.playlist.length) {
                    this.currentIndex = this.playlist.length - 1;
                }
                this.play(this.currentIndex);
            } else {
                this.currentIndex = 0;
                this.audio.src = '';
                this.elements.songTitle.textContent = '未选择歌曲';
                this.elements.songArtist.textContent = '-';
            }
        }

        this.renderPlaylist();
        this.saveCurrentPlaylist().catch(err => console.error('保存播放列表失败:', err));
    }

    // 渲染播放列表
    renderPlaylist() {
        this.elements.playlistElement.innerHTML = '';

        this.playlist.forEach((song, index) => {
            const li = document.createElement('li');
            li.className = 'playlist-item';
            if (index === this.currentIndex) {
                li.classList.add('playing');
            }

            li.innerHTML = `
                <span class="song-number">${index + 1}.</span>
                <span class="song-name">${song.name}</span>
                <span class="song-duration">${song.duration || '--:--'}</span>
                <button class="btn-remove" data-index="${index}" title="删除">×</button>
            `;

            li.addEventListener('click', (e) => {
                if (e.target.classList.contains('btn-remove')) {
                    this.removeFromPlaylist(parseInt(e.target.dataset.index));
                } else {
                    this.play(index);
                }
            });
            this.elements.playlistElement.appendChild(li);
        });
    }

    // 解析LRC歌词
    parseLRC(lrcText) {
        const lyrics = [];
        const lines = lrcText.split('\n');

        // LRC时间标签正则表达式: [mm:ss.xx]
        const timeRegex = /\[(\d{2}):(\d{2})(\.\d{2,3})?\]/;

        lines.forEach((line, index) => {
            const match = line.match(timeRegex);
            if (match) {
                const minutes = parseInt(match[1]);
                const seconds = parseInt(match[2]);
                const milliseconds = match[3] ? parseFloat(match[3]) : 0;
                const time = minutes * 60 + seconds + milliseconds;

                // 获取歌词内容（去除时间标签）
                const content = line.replace(timeRegex, '').trim();

                if (content) {
                    lyrics.push({
                        time: time,
                        content: content,
                        index: index
                    });
                }
            }
        });

        return lyrics;
    }

    // 加载歌词
    async loadLyrics(songName) {
        const lrcText = await this.fetchLrcFile(songName);
        if (!lrcText) {
            this.showNoLyrics();
            return;
        }

        this.lyrics = this.parseLRC(lrcText);
        this.showLyrics();
    }

    // 获取歌词文件
    async fetchLrcFile(songName) {
        // 1. 先尝试从当前歌曲关联的lrc文件获取
        const currentSong = this.playlist[this.currentIndex];
        if (currentSong) {
            const songInLibrary = this.musicLibrary.find(s =>
                s.name === currentSong.name && s.url === currentSong.url
            );
            if (songInLibrary && songInLibrary.lrcFile) {
                try {
                    const buffer = await songInLibrary.lrcFile.arrayBuffer();
                    const bytes = new Uint8Array(buffer);
                    console.log('LRC文件前20字节:', Array.from(bytes.slice(0, 20)));

                    // 检查BOM
                    if (bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
                        // UTF-8 BOM
                        const text = new TextDecoder('utf-8').decode(buffer.slice(3));
                        console.log('使用UTF-8 BOM解码');
                        return text;
                    }

                    // 尝试GBK解码
                    const text = new TextDecoder('gbk').decode(buffer);
                    console.log('解码后前50字符:', text.slice(0, 50));
                    return text;
                } catch (err) {
                    console.error('读取lrc文件失败:', err);
                }
            }
        }

        return null;
    }

    // 显示歌词
    showLyrics() {
        console.log('showLyrics called, lyricsContainer:', this.lyricsContainer, 'lyrics length:', this.lyrics.length);
        if (!this.lyricsContainer) {
            console.log('lyricsContainer is null!');
            return;
        }

        if (this.lyrics.length === 0) {
            this.showNoLyrics();
            return;
        }

        this.lyricsContainer.innerHTML = this.lyrics.map((lyric, index) => `
            <p class="lyric-line${index === 0 ? ' active' : ''}" data-index="${index}">${lyric.content}</p>
        `).join('');

        this.currentLyricIndex = 0;
        console.log('Lyrics rendered, container innerHTML:', this.lyricsContainer.innerHTML.substring(0, 100));
    }

    // 显示无歌词
    showNoLyrics() {
        if (!this.lyricsContainer) return;
        this.lyricsContainer.innerHTML = '<p class="no-lyrics">暂无歌词</p>';
        this.lyrics = [];
        this.currentLyricIndex = 0;
    }

    // 更新歌词显示
    updateLyrics() {
        if (!this.lyrics.length || !this.lyricsContainer) return;

        const currentTime = this.audio.currentTime;
        let activeIndex = 0;

        // 查找当前时间对应的歌词
        for (let i = 0; i < this.lyrics.length; i++) {
            if (currentTime >= this.lyrics[i].time) {
                activeIndex = i;
            } else {
                break;
            }
        }

        if (activeIndex !== this.currentLyricIndex) {
            this.currentLyricIndex = activeIndex;

            // 更新活跃歌词样式
            const lines = this.lyricsContainer.querySelectorAll('.lyric-line');
            lines.forEach((line, index) => {
                if (index === this.currentLyricIndex) {
                    line.classList.add('active');
                    // 滚动到当前歌词（居顶）
                    this.scrollToActiveLyric();
                } else {
                    line.classList.remove('active');
                }
            });
        }
    }

    // 加载LRC歌词文件（通过fetch）
    async loadLrcFromUrl(url) {
        try {
            const response = await fetch(url);
            const text = await response.text();
            this.lyrics = this.parseLRC(text);
            this.showLyrics();
        } catch (err) {
            console.error('加载LRC文件失败:', err);
            this.showNoLyrics();
        }
    }
}