class MusicPlayer {
    constructor() {
        this.audio = document.getElementById('audio-element');
        this.playlist = [];
        this.currentIndex = 0;
        this.isPlaying = false;
        this.playMode = 'list'; // list, single, random
        this.volume = 1;
        this.lyrics = [];

        this.initElements();
        this.bindEvents();
        this.loadConfig();
    }

    initElements() {
        this.elements = {
            playBtn: document.querySelector('.play-btn'),
            prevBtn: document.querySelector('.prev-btn'),
            nextBtn: document.querySelector('.next-btn'),
            modeBtn: document.querySelector('.mode-btn'),
            volumeBtn: document.querySelector('.volume-btn'),
            volumeSlider: document.querySelector('.volume-slider'),
            progressBar: document.querySelector('.progress-bar'),
            progressFilled: document.querySelector('.progress-filled'),
            currentTime: document.querySelector('.current-time'),
            duration: document.querySelector('.duration'),
            songTitle: document.querySelector('.song-title'),
            songArtist: document.querySelector('.song-artist'),
            playlistElement: document.getElementById('playlist'),
            musicFolder: document.getElementById('music-folder'),
            lyricsFolder: document.getElementById('lyrics-folder'),
            scanMusicBtn: document.getElementById('scan-music')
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
        if (this.elements.volumeSlider) {
            this.elements.volumeSlider.addEventListener('input', (e) => this.setVolume(e.target.value));
        }
        if (this.elements.progressBar) {
            this.elements.progressBar.addEventListener('click', (e) => this.setProgress(e));
        }
        if (this.elements.scanMusicBtn) {
            this.elements.scanMusicBtn.addEventListener('click', () => this.scanMusic());
        }

        // 音频事件
        this.audio.addEventListener('loadedmetadata', () => this.updateDuration());
        this.audio.addEventListener('timeupdate', () => this.updateProgress());
        this.audio.addEventListener('ended', () => this.handleEnded());
        this.audio.addEventListener('error', () => this.handleAudioError());
    }

    togglePlay() {
        if (this.playlist.length === 0) return;

        if (this.isPlaying) {
            this.audio.pause();
            this.elements.playBtn.textContent = '▶';
        } else {
            this.audio.play();
            this.elements.playBtn.textContent = '⏸';
        }

        this.isPlaying = !this.isPlaying;
        this.updateAlbumArtAnimation();
    }

    play(index) {
        if (index < 0 || index >= this.playlist.length) return;

        this.currentIndex = index;
        const song = this.playlist[index];
        this.audio.src = song.url;
        this.audio.load();

        // 更新UI
        this.elements.songTitle.textContent = song.name;
        this.elements.songArtist.textContent = song.artist || '未知艺术家';

        // 更新播放列表高亮
        this.updatePlaylistHighlight();

        // 自动播放
        if (this.isPlaying) {
            this.audio.play();
        }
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

    loadConfig() {
        const config = localStorage.getItem('musicPlayerConfig');
        if (config) {
            const parsedConfig = JSON.parse(config);
            if (this.elements.musicFolder) {
                this.elements.musicFolder.value = parsedConfig.musicFolder || '';
            }
            if (this.elements.lyricsFolder) {
                this.elements.lyricsFolder.value = parsedConfig.lyricsFolder || '';
            }
            this.volume = parsedConfig.volume || 1;
            if (this.elements.volumeSlider) {
                this.elements.volumeSlider.value = this.volume;
            }
        }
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
        input.accept = 'audio/mp3,audio/mpeg';
        input.multiple = true;

        input.addEventListener('change', (e) => {
            const files = e.target.files;
            for (let i = 0; i < files.length; i++) {
                const file = files[i];
                if (file.type.includes('audio')) {
                    const url = URL.createObjectURL(file);
                    const song = {
                        name: file.name.replace(/\.(mp3|mpeg)$/i, ''),
                        url: url,
                        artist: '未知艺术家'
                    };
                    this.playlist.push(song);
                }
            }
            this.renderPlaylist();

            // 如果是第一个文件，自动播放
            if (this.playlist.length > 0 && !this.isPlaying) {
                this.play(0);
            }
        });

        input.click();
    }

    addFile(file) {
        if (file.type.includes('audio')) {
            const url = URL.createObjectURL(file);
            const song = {
                name: file.name.replace(/\.(mp3|mpeg)$/i, ''),
                url: url,
                artist: '未知艺术家'
            };
            this.playlist.push(song);
            this.renderPlaylist();

            if (this.playlist.length === 1) {
                this.play(0);
            }
        }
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

    // 播放列表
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
}