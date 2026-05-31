// 页面加载完成后初始化
document.addEventListener('DOMContentLoaded', function() {
    console.log('音乐播放器已加载');

    // 确保MusicPlayer类已定义
    if (typeof MusicPlayer === 'undefined') {
        console.error('MusicPlayer类未定义，请确保player.js先于script.js加载');
        return;
    }

    // 初始化播放器
    window.player = new MusicPlayer();

    // 加载保存的配置
    window.player.loadConfig();

    // 添加键盘快捷键支持
    document.addEventListener('keydown', function(e) {
        // 避免在输入框中触发快捷键
        if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') {
            return;
        }

        // 空格键播放/暂停
        if (e.code === 'Space') {
            e.preventDefault();
            if (window.player) {
                window.player.togglePlay();
            }
        }

        // 左右箭头键切换歌曲
        if (e.code === 'ArrowLeft') {
            if (window.player) {
                window.player.prev();
            }
        }

        if (e.code === 'ArrowRight') {
            if (window.player) {
                window.player.next();
            }
        }

        // M键静音
        if (e.code === 'KeyM') {
            if (window.player) {
                const volumeSlider = document.querySelector('.volume-slider');
                if (volumeSlider) {
                    if (parseFloat(volumeSlider.value) > 0) {
                        volumeSlider.dataset.lastVolume = volumeSlider.value;
                        volumeSlider.value = 0;
                    } else {
                        volumeSlider.value = volumeSlider.dataset.lastVolume || 1;
                    }
                    window.player.setVolume(volumeSlider.value);
                }
            }
        }
    });

    // 拖拽文件到窗口支持
    document.addEventListener('dragover', function(e) {
        e.preventDefault();
        e.stopPropagation();
    });

    document.addEventListener('drop', function(e) {
        e.preventDefault();
        e.stopPropagation();

        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0 && window.player) {
            window.player.addFilesToLibrary(files);
        }
    });

    // 页面可见性变化处理
    document.addEventListener('visibilitychange', function() {
        if (document.hidden && window.player && window.player.isPlaying) {
            // 可选：页面隐藏时暂停播放
            // window.player.audio.pause();
        }
    });
});