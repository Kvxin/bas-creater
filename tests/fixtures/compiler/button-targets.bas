def button obj_c_seek0 {
    text = "回到片头"
    x = 20%
    y = 80%
    target = seek {
        time = 0.001s
    }
    duration = 5s
}

def button obj_c_seek30 {
    text = "空降 30s"
    x = 45%
    y = 80%
    target = seek {
        time = 30s
    }
    duration = 5s
}

def button obj_c_av {
    text = "跳转视频"
    x = 70%
    y = 80%
    target = av {
        av = 1714157
        page = 2
        time = 90s
    }
    duration = 5s
}

def button obj_c_bgm {
    text = "跳转番剧"
    x = 70%
    y = 60%
    target = bangumi {
        seasonId = 28228738
        episodeId = 317925
        time = 12s
    }
    duration = 5s
}
