import * as core from '@actions/core'
import * as github from '@actions/github'
import * as tc from '@actions/tool-cache'
import { getConfig, type Version } from './config'
import main from './main'

main().catch(err => {
    core.setFailed(err)
    process.exit(1)
})
